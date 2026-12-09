function Get-ElectronBaseline([string] $Destination) {
    $asset = 'v0.32.0/New-World-Setup-0.32.0-x64.exe'
    $checksum = 'f32e119ac3434148ece61f70c41e89c7ade0a2017bed431e60a67e1d28c0be91'
    $sources = @("https://dl.writenewworld.com/$asset", "https://github.com/littleboylinlin/New_World/releases/download/$asset")
    foreach ($url in $sources) {
        curl.exe --fail --location --retry 2 --max-time 240 $url --output $Destination
        if ($LASTEXITCODE -eq 0 -and (Get-FileHash $Destination).Hash -eq $checksum) { return }
        Remove-Item $Destination -ErrorAction SilentlyContinue
    }
    throw 'Unable to download the verified v0.32.0 installer'
}
