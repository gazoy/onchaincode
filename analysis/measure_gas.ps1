# Measures the gas of tokenURI for every minted token of the three collections on Ethereum mainnet,
# with eth_estimateGas against a public node, and writes gas_mainnet.csv in the current folder.
# Read-only: it sends no transaction, signs nothing and needs no wallet or key.
# Run:  powershell -ExecutionPolicy Bypass -File .\measure_gas.ps1

$Rpc = "https://ethereum-rpc.publicnode.com"
$Cap = "0x1000000"   # 16,777,216: the per-call gas cap
$Contracts = [ordered]@{
  "Federation"     = "0xAf021Af8808Ba856F231f0F1b41095d40304D7c9"
  "Byzantine"      = "0x0915d9d0404F3F9bA88b4E9ED32fd4B217b264db"
  "Learned Flight" = "0x9fa4c2D31CBC7Cd286aE7033Ec23873486dFaCae"
}
$SEL_TOKENURI = "0xc87b56dd"   # tokenURI(uint256)
$SEL_SUPPLY   = "0x18160ddd"   # totalSupply()
$SEL_REVEALED = "0x51830227"   # revealed(uint256), as the project sites call it
$SEL_SHARED   = "0x1dc3cab5"   # Federation: sharedWeights(), as its site calls it

$script:id = 0
function Rpc($method, $params) {
  $script:id++
  $body = @{ jsonrpc = "2.0"; id = $script:id; method = $method; params = $params } | ConvertTo-Json -Depth 6 -Compress
  for ($try = 0; $try -lt 3; $try++) {
    try {
      $r = Invoke-RestMethod -Uri $Rpc -Method Post -ContentType "application/json" -Body $body -TimeoutSec 60
      return $r
    } catch { Start-Sleep -Seconds 2 }
  }
  return $null
}
function Num($hex) { return [int64][System.Numerics.BigInteger]::Parse("0" + $hex.Substring(2), [System.Globalization.NumberStyles]::AllowHexSpecifier) }
function Word($n) { return ([System.Numerics.BigInteger]$n).ToString("x").TrimStart("0").PadLeft(64, "0") }

$block = (Rpc "eth_blockNumber" @()).result
Write-Host "Block $((Num $block))"
$rows = @()
foreach ($name in $Contracts.Keys) {
  $addr = $Contracts[$name]
  $sup = (Rpc "eth_call" @(@{ to = $addr; data = $SEL_SUPPLY }, $block)).result
  $supply = if ($sup) { Num $sup } else { 0 }
  Write-Host "$name : totalSupply $supply"
  # token ids may start at 0 or 1: try 0 .. supply, and keep those that answer
  for ($t = 0; $t -le $supply; $t++) {
    $arg = Word $t
    $g = Rpc "eth_estimateGas" @(@{ to = $addr; data = $SEL_TOKENURI + $arg; gas = $Cap }, $block)
    if ($g -eq $null -or $g.error) { continue }
    $rev = (Rpc "eth_call" @(@{ to = $addr; data = $SEL_REVEALED + $arg }, $block)).result
    $revealed = if ($rev -and $rev.Length -ge 66) { [int]((Num $rev) -ne 0) } else { "" }
    $rows += [pscustomobject]@{ collection = $name; call = "tokenURI"; token = $t; revealed = $revealed; gas = (Num $g.result); block = (Num $block) }
    Write-Host -NoNewline "."
  }
  Write-Host ""
  if ($name -eq "Federation") {
    $g = Rpc "eth_estimateGas" @(@{ to = $addr; data = $SEL_SHARED; gas = $Cap }, $block)
    if ($g -and -not $g.error) { $rows += [pscustomobject]@{ collection = $name; call = "sharedWeights"; token = ""; revealed = ""; gas = (Num $g.result); block = (Num $block) } }
  }
}
$rows | Export-Csv -NoTypeInformation -Path "gas_mainnet.csv"
$rows | Group-Object collection, call | ForEach-Object {
  $m = $_.Group | Measure-Object gas -Maximum -Minimum -Average
  "{0,-30} n={1,-4} min={2,-10} mean={3,-10:N0} max={4}" -f $_.Name, $m.Count, $m.Minimum, $m.Average, $m.Maximum
}
Write-Host "Wrote gas_mainnet.csv"
