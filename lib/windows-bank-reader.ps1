$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$client = $null
$handler = $null
$response = $null
$stream = $null
$memory = $null
try {
    $packet = [Console]::In.ReadToEnd() | ConvertFrom-Json
    $uri = [Uri]$packet.url
    if ($uri.Scheme -ne 'https' -or $uri.Host -ne 'papi.icbc.com.cn' -or
        -not $uri.IsDefaultPort -or $uri.UserInfo -or $uri.Fragment -or
        $uri.AbsolutePath -ne '/cmspage/columns/webpart/webservice/channelSummaryList') {
        throw 'Unsupported public endpoint'
    }
    Add-Type -AssemblyName System.Net.Http
    # TLS 1.2 remains certificate-validated; no global OS settings are changed.
    [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]::Tls12
    $handler = [System.Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $handler.AutomaticDecompression = [System.Net.DecompressionMethods]::GZip -bor [System.Net.DecompressionMethods]::Deflate
    if ($packet.proxy) {
        $proxyUri = [Uri]$packet.proxy
        if ($proxyUri.Scheme -notin @('http', 'https')) { throw 'Unsupported proxy' }
        $webProxy = [System.Net.WebProxy]::new($proxyUri.Scheme + '://' + $proxyUri.Authority)
        if ($proxyUri.UserInfo) {
            $credentials = $proxyUri.UserInfo -split ':', 2
            $proxyPassword = if ($credentials.Length -gt 1) { [Uri]::UnescapeDataString($credentials[1]) } else { '' }
            $webProxy.Credentials = [System.Net.NetworkCredential]::new([Uri]::UnescapeDataString($credentials[0]), $proxyPassword)
        }
        $handler.Proxy = $webProxy
        $handler.UseProxy = $true
    } else {
        $handler.UseProxy = $false
    }
    $client = [System.Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromMilliseconds([double]$packet.timeoutMs)
    $client.DefaultRequestHeaders.TryAddWithoutValidation('User-Agent', 'Mozilla/5.0 (compatible; YangmaoRadar/0.5; public bank reader)') | Out-Null
    $client.DefaultRequestHeaders.TryAddWithoutValidation('Accept', 'application/json, text/plain, */*') | Out-Null
    $client.DefaultRequestHeaders.TryAddWithoutValidation('Referer', 'https://www.icbc.com.cn/column/1438058326469787985.html') | Out-Null
    $client.DefaultRequestHeaders.TryAddWithoutValidation('Origin', 'https://www.icbc.com.cn') | Out-Null
    $response = $client.GetAsync($uri, [System.Net.Http.HttpCompletionOption]::ResponseHeadersRead).GetAwaiter().GetResult()
    if ($response.Content.Headers.ContentLength -gt 2000000) { throw 'Response exceeds limit' }
    $stream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
    $memory = [System.IO.MemoryStream]::new()
    $buffer = [byte[]]::new(8192)
    while (($count = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) {
        if (($memory.Length + $count) -gt 2000000) { throw 'Response exceeds limit' }
        $memory.Write($buffer, 0, $count)
    }
    $outputPacket = @{
        ok = $true
        status = [int]$response.StatusCode
        bodyBase64 = [Convert]::ToBase64String($memory.ToArray())
    }
    [Console]::Out.Write(($outputPacket | ConvertTo-Json -Compress))
} catch {
    $kind = $_.Exception.GetBaseException().GetType().Name
    # Do not echo exception messages, URLs or proxy credentials.
    [Console]::Out.Write((@{ok=$false; code='WINDOWS_BANK_FAILED'; detail=$kind} | ConvertTo-Json -Compress))
} finally {
    if ($stream) { $stream.Dispose() }
    if ($memory) { $memory.Dispose() }
    if ($response) { $response.Dispose() }
    if ($client) { $client.Dispose() } elseif ($handler) { $handler.Dispose() }
}
