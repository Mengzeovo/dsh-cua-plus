# 交替运行原版和替换后端，减少时段差异带来的偏差。用法：pwsh -File harness/ab.ps1 -Rounds 2 -Cases 'cases/02-long-list.test.mjs','cases/03-dynamic-button.test.mjs'
param(
  [int]$Rounds = 2,
  [string[]]$Cases = @('cases/02-long-list.test.mjs', 'cases/03-dynamic-button.test.mjs', 'cases/06-screenshot-cost.test.mjs'),
  [string]$Patch = (Join-Path $PSScriptRoot '..\..\dev\cua-mcp.patch.yml'),
  [string]$Variant = 'plus-0.1.0'
)
for ($i = 1; $i -le $Rounds; $i++) {
  foreach ($v in @('native', $Variant)) {
    if ($v -eq 'native') { Remove-Item Env:DSH_CUA_PATCH -ErrorAction SilentlyContinue; $env:DSH_CUA_VARIANT = 'native' }
    else { $env:DSH_CUA_PATCH = $Patch; $env:DSH_CUA_VARIANT = $v }
    $t0 = Get-Date
    $out = node --test --test-concurrency=1 @Cases 2>&1
    $pass = ($out | Select-String -Pattern '^ℹ pass (\d+)').Matches.Groups[1].Value
    $fail = ($out | Select-String -Pattern '^ℹ fail (\d+)').Matches.Groups[1].Value
    '{0} 第{1}轮 {2}：pass {3} fail {4}，{5} 秒' -f (Get-Date -Format 'HH:mm:ss'), $i, $v, $pass, $fail, [int]((Get-Date) - $t0).TotalSeconds
    $out | Select-String -Pattern '^\s*✖ ' | Select-Object -First 4 | ForEach-Object { '    ' + $_.Line.Trim() }
  }
}
