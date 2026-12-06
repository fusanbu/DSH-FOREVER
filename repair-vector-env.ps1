# 修复本地语义召回（向量）的 python 依赖。
#
# 为什么需要它：
#   DSH 自带一套 python 运行时（~/.dsh/dsh-runtimes/dsh-primary-runtime）。
#   它在「版本/摘要变了」或「目录被判成不完整」时，会把整套运行时按安装包**整份重铺**，
#   site-packages 一起覆盖。`onnxruntime` / `tokenizers` 不在官方清单里（是手动装的），
#   于是每次 DSH 升级后第一次用到 python，它们就没了 —— 表现是向量服务秒崩、
#   面板还显示「已开启」，语义召回静默失效。
#
# 什么时候跑：DSH 升级后、或设置页「检查连接」报 `No module named 'onnxruntime'` 时。
#
# 用法：powershell -ExecutionPolicy Bypass -File .\repair-vector-env.ps1

$ErrorActionPreference = 'Stop'

function Resolve-DshPython {
  if ($env:DSH_PYTHON -and (Test-Path -LiteralPath $env:DSH_PYTHON)) { return $env:DSH_PYTHON }
  $home_ = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
  $cands = @(
    (Join-Path $home_ 'dsh-runtimes/dsh-primary-runtime/dependencies/python/python.exe'),
    (Join-Path $home_ 'dsh-runtimes/dsh-primary-runtime/dependencies/python/bin/python3')
  )
  foreach ($c in $cands) { if (Test-Path -LiteralPath $c) { return $c } }
  throw '找不到 DSH 自带的 python（找过 DSH_PYTHON 和 ~/.dsh/dsh-runtimes/...）'
}

$py = Resolve-DshPython
Write-Host "python: $py"

& $py -m pip install --disable-pip-version-check onnxruntime tokenizers
if ($LASTEXITCODE -ne 0) { throw "pip 装包失败（exit $LASTEXITCODE）" }

& $py -c "import onnxruntime, tokenizers; print('onnxruntime', onnxruntime.__version__, '| tokenizers', tokenizers.__version__)"
if ($LASTEXITCODE -ne 0) { throw '装完仍然 import 不到，看上面 pip 的输出' }

# 模型文件也得在：<dataDir>/vector/models/bge-m3-onnx/ 下三个权重名之一。
# 2026-11-28：量化版叫 model_quantized.onnx / model_int8.onnx，不再只认 model.onnx。
$homeDir = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$modelDir = Join-Path $homeDir 'forever/vector/models/bge-m3-onnx'
$weights = @('model_quantized.onnx', 'model_int8.onnx', 'onnx/model_quantized.onnx', 'onnx/model_int8.onnx', 'model.onnx', 'onnx/model.onnx')
$found = $weights | Where-Object { Test-Path -LiteralPath (Join-Path $modelDir $_) } | Select-Object -First 1
if ($found) {
  Write-Host "模型在：$modelDir（$found）"
} else {
  Write-Host "警告：模型不在 $modelDir —— 设置页里要重新下载/部署 bge-m3 ONNX，索引也要重建。"
}

Write-Host ''
Write-Host '好了。DSH 侧 30 秒内会重新探活（或去设置页点「检查连接」）。'
Write-Host '第一次检索会把模型加载起来，可能要几秒到几十秒；闲置 10 分钟后它会自己退出，把内存还给系统。'