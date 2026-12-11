# Finds the gas tokenURI needs by binary search on eth_call's gas allowance (works above the
# 16,777,216 transaction cap, where eth_estimateGas cannot). Read-only. Writes gas_bisect.csv.
$Rpc = "https://ethereum-rpc.publicnode.com"
$Jobs = @(
  @{ name = "Learned Flight"; addr = "0x9fa4c2D31CBC7Cd286aE7033Ec23873486dFaCae"; ids = 1..10 },
  @{ name = "Federation";     addr = "0xAf021Af8808Ba856F231f0F1b41095d40304D7c9"; ids = 1..2 },   # cross-check against estimateGas
  @{ name = "Byzantine";      addr = "0x0915d9d0404F3F9bA88b4E9ED32fd4B217b264db"; ids = 1..2 }    # cross-check against estimateGas
)
function Post($method, $params) {
  $b = @{ jsonrpc = "2.0"; id = 1; method = $method; params = $params } | ConvertTo-Json -Depth 6 -Compress
  for ($i = 0; $i -lt 3; $i++) { try { return Invoke-RestMethod -Uri $Rpc -Method Post -ContentType "application/json" -Body $b -TimeoutSec 120 } catch { Start-Sleep 2 } }
  return $null
}
$block = (Post "eth_blockNumber" @()).result
function Ok($addr, $data, $gas) {
  $r = Post "eth_call" @(@{ to = $addr; data = $data; gas = "0x" + $gas.ToString("x") }, $block)
  return ($r -ne $null -and $r.result -and $r.result.Length -gt 130)
}
$rows = @()
foreach ($j in $Jobs) {
  foreach ($t in $j.ids) {
    $data = "0xc87b56dd" + $t.ToString("x").PadLeft(64, "0")
    $lo = 21000; $hi = 100000000
    if (-not (Ok $j.addr $data $hi)) { Write-Host "$($j.name) $t : fails even at 100M (or token missing)"; continue }
    while ($hi - $lo -gt 2000) { $mid = [int64](($lo + $hi) / 2); if (Ok $j.addr $data $mid) { $hi = $mid } else { $lo = $mid } }
    $est = Post "eth_estimateGas" @(@{ to = $j.addr; data = $data }, $block)
    $e = if ($est -and $est.result) { [int64][System.Numerics.BigInteger]::Parse("0" + $est.result.Substring(2), [System.Globalization.NumberStyles]::AllowHexSpecifier) } else { "" }
    $rows += [pscustomobject]@{ collection = $j.name; token = $t; gas_bisect = $hi; gas_estimate = $e; block = [int64][System.Numerics.BigInteger]::Parse("0" + $block.Substring(2), [System.Globalization.NumberStyles]::AllowHexSpecifier) }
    "{0,-15} token {1,-3} needs about {2:N0} gas (estimateGas: {3})" -f $j.name, $t, $hi, $e
  }
}
$rows | Export-Csv -NoTypeInformation -Path "gas_bisect.csv"
Write-Host "Wrote gas_bisect.csv"
