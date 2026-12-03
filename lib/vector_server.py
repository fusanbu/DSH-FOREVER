#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
FOREVER 本地 embedding 服务（bge-m3 ONNX，CPU）。

── 它为什么存在 ──

插件是零依赖的（import 到 profile 里没有的包会让 DSH 起不来），本地推理又绕不开
onnxruntime 这个原生模块。所以推理放在**插件外面的一个 Python 进程**里：
DSH 自带 Python，模型和依赖放在数据目录，Node 侧只通过 HTTP 说话。
插件本身仍然一行业务依赖都不加。

── 进程生命周期（2026-11-28 第 5 批 V1）──

这个进程以前会赖着不走：关掉开关只是「Node 不再用它」，进程本身还在，关 DSH
也带不走它（Windows 不替它收尸），于是 1GB+ 内存一直挂着，只能重启电脑。

现在有三道闸：
  1. `--idle-sec`：超过这么久没收到真正的 `POST /v1/embeddings` 就自己退出。
     **`GET /health` 绝不刷新计时** —— 否则面板轮询会无限续命，永远睡不着。
  2. `--parent-pid`：每 3 秒看一眼父进程（DSH）还在不在，没了就跟着退。
  3. `POST /shutdown`：给 Node 侧一个「立刻停」的硬开关。只监听 127.0.0.1，
     可选 `--token` 校验，防止任意网页往本地端口打一个 POST 就把服务关掉。

接口：

  POST /v1/embeddings  {"model": "...", "input": ["文本", ...]}
    → {"object":"list","model":...,"data":[{"object":"embedding","index":i,"embedding":[...]}]}
  GET  /health        → {"ok":true,"dim":1024,"model":"bge-m3","pid":...,"variant":...}
  POST /shutdown      → {"ok":true}，200ms 内退出进程

接口形状故意做成 OpenAI 兼容，这样插件里那条 `openai` provider 原样能用，
不需要为本地再写一套。

── 用法 ──

  python vector_server.py --model-dir <目录> --port 11435 \
         [--parent-pid 1234] [--idle-sec 600] [--token xxx]

模型目录里要有 tokenizer.json，以及下面三个之一：
model_quantized.onnx / model_int8.onnx / model.onnx（也认 onnx/ 子目录）。
`--no-model` 是不加载模型的自检模式（只跑生命周期，供测试用，不依赖 onnxruntime）。
"""

import argparse
import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# bge-m3 的上下文上限是 8192 token。以前写死 512，等于**每篇档案只喂了前四五百字** ——
# 后半截（往往是结论、坑、参数）在语义上等于不存在，而"这篇讲什么"看起来又是对的，
# 所以没人会发现。这里取 1536：覆盖九成档案的全文，又不至于让 CPU 推理慢到不可用。
MAX_LEN = 1536
# 一次最多接多少条，防一个坏请求把内存打满。
MAX_BATCH = 64
# 请求体上限（字节）。2MB 足够放下 64 条 × 几万字，再大就是有人塞了怪东西。
MAX_BODY = 2_000_000
# 权重文件名优先级：量化版优先，其次 fp32 全量。同一时刻磁盘上只放一个。
MODEL_FILES = ("model_quantized.onnx", "model_int8.onnx", "model.onnx")
# Windows 的 GetExitCodeProcess 用它表示「进程还活着」。
STILL_ACTIVE = 259


def log(msg):
    sys.stderr.write(f"[vector-server] {msg}\n")
    sys.stderr.flush()


def resolve_model_file(model_dir):
    """按优先级找权重文件。Node 侧的 `resolveModelFile` 用的是同一套顺序。"""
    for base in (model_dir, os.path.join(model_dir, "onnx")):
        for name in MODEL_FILES:
            path = os.path.join(base, name)
            if os.path.exists(path):
                return path
    return ""


def read_json(path):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except Exception:  # noqa: BLE001 —— 缺文件 / 坏了都当没有
        return None


def detect_variant(model_dir, model_file):
    """
    这一份权重到底是 int8 还是 fp32。

    `variant.json` 是安装器写的元数据，最可信；没有就按文件名推断。
    只用来回传给 Node 做索引口径（`bge-m3:int8`），不参与推理。
    """
    meta = read_json(os.path.join(model_dir, "variant.json")) or {}
    kind = str(meta.get("variant") or "").strip().lower()
    if kind in ("int8", "fp32", "custom"):
        return kind
    name = os.path.basename(model_file or "").lower()
    if "quantized" in name or "int8" in name or "uint8" in name:
        return "int8"
    if name == "model.onnx" or "fp32" in name:
        return "fp32"
    return "custom"


def effective_max_len(model_dir):
    """
    模型实际能吃多长。

    bge-m3 的 config.json 写的是 8194，减掉 XLM-R 的 special tokens 偏移 2 之后
    还有 8192，所以这里仍然是 1536。但将来有人手动挂一个 512 上限的 ONNX 进来时，
    这行能挡住「越界报错」而不是等它崩。
    """
    cfg = read_json(os.path.join(model_dir, "config.json")) or {}
    try:
        positions = int(cfg.get("max_position_embeddings"))
    except (TypeError, ValueError):
        positions = 0
    if positions > 0:
        return max(2, min(MAX_LEN, positions - 2))
    return MAX_LEN


class FakeEmbedder:
    """`--no-model` 自检模式：不碰 onnxruntime，只回确定性的假向量。"""

    dim = 8

    def encode(self, texts):
        out = []
        for text in texts:
            seed = abs(hash(str(text)))
            vec = [((seed >> (i * 5)) & 0xFF) / 255.0 - 0.5 for i in range(self.dim)]
            norm = sum(x * x for x in vec) ** 0.5 or 1.0
            out.append([x / norm for x in vec])
        return out


class Embedder:
    def __init__(self, model_dir, max_len, model_file):
        # 把重依赖放到构造函数里：`--no-model` 自检和测试就不需要 onnxruntime，
        # 没有原生包的环境也能把生命周期跑完。
        import numpy as np
        import onnxruntime as ort
        from tokenizers import Tokenizer

        self.np = np
        self.model_file = model_file
        tok_path = os.path.join(model_dir, "tokenizer.json")
        if not os.path.exists(tok_path):
            raise SystemExit(f"找不到 tokenizer：{tok_path}")

        self.tokenizer = Tokenizer.from_file(tok_path)
        self.tokenizer.enable_truncation(max_length=max_len)
        # pad_id 从 tokenizer 自己的词表里查：写死 1 是 XLM-R 的值，
        # 换一个导出（比如 bge-m3 的某些版本）就可能不是 —— 而 pad_id 错一位，
        # 注意力掩码就把那条填充当真 token 算，向量会静默偏掉。
        pad_id = 1
        try:
            got = self.tokenizer.token_to_id("<pad>")
            if isinstance(got, int) and got >= 0:
                pad_id = got
        except Exception:  # noqa: BLE001 —— 查不到就退回 XLM-R 的 1
            pad_id = 1
        self.pad_id = pad_id
        self.tokenizer.enable_padding(pad_id=pad_id, pad_token="<pad>")

        opts = ort.SessionOptions()
        # 别把机器占满：她要在后台干活，不是要把你电脑风扇拉满。
        opts.intra_op_num_threads = max(1, (os.cpu_count() or 4) // 2)
        # 内存池常驻是把「一次同步时的临时峰值」钉死在进程里不还给系统。
        # 关掉这两项后，用完的临时内存会回到 OS；INT8 常驻大约 0.8~1.3GB。
        opts.enable_cpu_mem_arena = False
        opts.enable_mem_pattern = False
        # 保留 ORT_ENABLE_ALL：CPU 上算子融合对量化模型的速度影响比省下的内存更值。
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        self.session = ort.InferenceSession(model_file, opts, providers=["CPUExecutionProvider"])
        self.input_names = [i.name for i in self.session.get_inputs()]
        self.output_names = [o.name for o in self.session.get_outputs()]
        self.dim = 0

    def encode(self, texts):
        encodings = self.tokenizer.encode_batch(list(texts))
        ids = self.np.array([e.ids for e in encodings], dtype=self.np.int64)
        mask = self.np.array([e.attention_mask for e in encodings], dtype=self.np.int64)
        feeds = {}
        for name in self.input_names:
            if name == "input_ids":
                feeds[name] = ids
            elif name == "attention_mask":
                feeds[name] = mask
            elif name == "token_type_ids":
                feeds[name] = self.np.zeros_like(ids)
        outputs = self.session.run(self.output_names, feeds)
        # 这个导出带了 sentence_embedding（池化+归一化都在图里），有就直接用；
        # 没有才退回手动 CLS pooling —— 不同镜像站的导出不一定一样。
        if "sentence_embedding" in self.output_names:
            vecs = outputs[self.output_names.index("sentence_embedding")]
        else:
            vecs = outputs[0][:, 0, :]
        # 归一化，这样后面的余弦就是点积，省一半计算。
        norms = self.np.linalg.norm(vecs, axis=1, keepdims=True)
        norms[norms == 0] = 1.0
        vecs = vecs / norms
        self.dim = int(vecs.shape[1])
        return vecs.tolist()


class ServerState:
    """三根线程共用的状态：最后活跃时间、启动时间、服务器句柄、正在停。"""

    def __init__(self):
        self.server = None
        self.started = time.monotonic()
        self.last_active = time.monotonic()
        self.lock = threading.Lock()
        self.stopping = threading.Event()

    def touch(self):
        with self.lock:
            self.last_active = time.monotonic()

    def stop(self, reason=""):
        if self.stopping.is_set():
            return
        self.stopping.set()
        if reason:
            log(reason)
        # 给正在写响应的那条线程一点时间把 200 发出去，再关。
        time.sleep(0.15)
        try:
            if self.server is not None:
                self.server.shutdown()
        except Exception:  # noqa: BLE001
            pass
        time.sleep(0.1)
        os._exit(0)


def _parent_alive_windows(pid):
    """
    父进程还在不在。

    两个坑：
      · 每次 OpenProcess 拿到句柄必须 CloseHandle —— 3 秒一次，不关的话一天
        能漏掉近三万个句柄；
      · 打不开（返回 0）就按「已经没了」处理：父进程属于本用户，正常都能打开。
    """
    import ctypes
    from ctypes import wintypes

    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.OpenProcess.restype = wintypes.HANDLE
    k32.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    k32.GetExitCodeProcess.restype = wintypes.BOOL
    k32.GetExitCodeProcess.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
    k32.CloseHandle.restype = wintypes.BOOL
    k32.CloseHandle.argtypes = (wintypes.HANDLE,)

    handle = k32.OpenProcess(0x1000, False, int(pid))  # PROCESS_QUERY_LIMITED_INFORMATION
    if not handle:
        return False
    try:
        code = wintypes.DWORD(0)
        if not k32.GetExitCodeProcess(handle, ctypes.byref(code)):
            return False
        return code.value == STILL_ACTIVE
    finally:
        k32.CloseHandle(handle)


def parent_alive(pid):
    if not pid or pid <= 0 or pid == os.getpid():
        return True
    if os.name == "nt":
        return _parent_alive_windows(pid)
    # POSIX：信号 0 只做存在性检查。**Windows 上绝不能这么写** ——
    # os.kill(pid, 0) 在那边实际会 TerminateProcess，把父进程直接杀了。
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def watch_parent(state, pid, interval=3.0):
    while not state.stopping.is_set():
        time.sleep(interval)
        if state.stopping.is_set():
            return
        if not parent_alive(pid):
            state.stop("父进程已退出，跟着退出")
            return


def watch_idle(state, idle_sec, interval=1.0):
    while not state.stopping.is_set():
        time.sleep(interval)
        if idle_sec <= 0 or state.stopping.is_set():
            continue
        idle = time.monotonic() - state.last_active
        if idle >= idle_sec:
            state.stop(f"闲置 {int(idle)} 秒，自动退出")
            return


def make_handler(embedder, model_name, state, variant, model_file, idle_sec, token):
    uptime_base = state.started

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt, *args):  # 别往 stdout 刷请求日志
            pass

        def _send(self, code, payload):
            body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            try:
                self.wfile.flush()
            except Exception:  # noqa: BLE001
                pass

        def do_GET(self):
            path = self.path.split("?")[0]
            if path == "/health":
                # 关键：这里**不 touch**。探活只回答「在不在」，
                # 顺手续命会让面板轮询把这个进程永远钉住。
                self._send(200, {
                    "ok": True,
                    "dim": embedder.dim or 1024,
                    "model": model_name,
                    "pid": os.getpid(),
                    "variant": variant,
                    "modelFile": os.path.basename(model_file or ""),
                    "idleSec": idle_sec,
                    "uptimeSec": round(time.monotonic() - uptime_base, 1),
                })
            else:
                self._send(404, {"error": "not found"})

        def do_POST(self):
            path = self.path.split("?")[0]
            if path == "/shutdown":
                if self.headers.get("Content-Length"):
                    try:
                        self.rfile.read(int(self.headers.get("Content-Length") or 0))
                    except Exception:  # noqa: BLE001
                        pass
                if token and self.headers.get("X-Vector-Token") != token:
                    self._send(403, {"error": "token 不对"})
                    return
                self._send(200, {"ok": True})
                # 独立线程去关：shutdown() 会阻塞到 serve_forever 退出，
                # 在请求线程里做会把这次响应卡住。
                threading.Thread(target=state.stop, args=("收到 /shutdown，退出",), daemon=True).start()
                return
            if path != "/v1/embeddings":
                self._send(404, {"error": "not found"})
                return
            # 只有真正要向量才算「有人在用」。解析失败也算 —— 客户端确实找过来了。
            state.touch()
            try:
                length = int(self.headers.get("Content-Length") or 0)
                # 负数和超大都不接：不校验的话一个 `Content-Length: 99999999`
                # 就能让线程挂在 read 上把内存吃光（本地服务也一样会被打）。
                if length < 0 or length > MAX_BODY:
                    self._send(413, {"error": f"请求体过大（上限 {MAX_BODY} 字节）"})
                    return
                raw = self.rfile.read(length) if length else b"{}"
                body = json.loads(raw.decode("utf-8") or "{}")
                text = body.get("input")
                if isinstance(text, str):
                    texts = [text]
                elif isinstance(text, list):
                    texts = [str(t) for t in text]
                else:
                    raise ValueError("input 要是字符串或字符串数组")
                if len(texts) == 0:
                    raise ValueError("input 不能为空")
                if len(texts) > MAX_BATCH:
                    raise ValueError(f"一次最多 {MAX_BATCH} 条")
                vecs = embedder.encode(texts)
                self._send(200, {
                    "object": "list",
                    "model": model_name,
                    "data": [
                        {"object": "embedding", "index": i, "embedding": v}
                        for i, v in enumerate(vecs)
                    ],
                    "usage": {"prompt_tokens": 0, "total_tokens": 0},
                })
            except Exception as err:  # noqa: BLE001 —— 服务端要回错误而不是崩
                self._send(400, {"error": str(err)})

    return Handler


class LocalServer(ThreadingHTTPServer):
    # 退出时不用等闲着的请求线程收尾：它们都是 daemon。
    daemon_threads = True
    allow_reuse_address = True


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-dir", default="")
    ap.add_argument("--port", type=int, default=11435)
    ap.add_argument("--model-name", default="bge-m3")
    ap.add_argument("--parent-pid", type=int, default=0)
    ap.add_argument("--idle-sec", type=int, default=0)
    ap.add_argument("--token", default="")
    ap.add_argument("--no-model", action="store_true")
    args = ap.parse_args()

    started = time.time()
    if args.no_model:
        embedder = FakeEmbedder()
        model_file = ""
        variant = "custom"
        log("自检模式（--no-model）：不加载模型")
    else:
        if not args.model_dir:
            raise SystemExit("缺 --model-dir")
        model_file = resolve_model_file(args.model_dir)
        if not model_file:
            raise SystemExit(
                f"找不到模型：{args.model_dir}（要 {' / '.join(MODEL_FILES)} 之一，或 onnx/ 子目录）"
            )
        max_len = effective_max_len(args.model_dir)
        variant = detect_variant(args.model_dir, model_file)
        embedder = Embedder(args.model_dir, max_len, model_file)
        log(f"模型 {os.path.basename(model_file)}（{variant}），上下文上限 {max_len}")

    # 先算一条热身：让第一轮真实请求不用付冷启动的钱，顺便把维度探出来。
    embedder.encode(["热身"])

    state = ServerState()
    server = LocalServer(("127.0.0.1", args.port), make_handler(
        embedder, args.model_name, state, variant, model_file, args.idle_sec, args.token,
    ))
    state.server = server
    if args.idle_sec > 0:
        threading.Thread(target=watch_idle, args=(state, args.idle_sec), daemon=True).start()
    if args.parent_pid > 0:
        threading.Thread(target=watch_parent, args=(state, args.parent_pid), daemon=True).start()

    log(f"ready dim={embedder.dim} in {time.time() - started:.1f}s")
    log(f"listening 127.0.0.1:{args.port} pid={os.getpid()} variant={variant} idle={args.idle_sec}s")
    try:
        # poll_interval 默认 0.5 秒：/shutdown 之后要等它醒才退，用户感知就是慢半拍。
        # 压到 0.1 秒，整个退出（含 150ms 让响应写完）落在 300ms 内。
        server.serve_forever(poll_interval=0.1)
    finally:
        # 正常走到这里只有一种情况：有人调了 shutdown。主线程也别留。
        try:
            server.server_close()
        except Exception:  # noqa: BLE001
            pass
        os._exit(0)


if __name__ == "__main__":
    main()