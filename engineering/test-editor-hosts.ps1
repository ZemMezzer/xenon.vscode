$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'editor-evidence.ps1')
$directory = [IO.Directory]::CreateTempSubdirectory('xenon-editor-hosts-')
try {
    $id = [guid]::NewGuid().ToString() + '/development-host'
    $path = Join-Path $directory.FullName 'development-host.jsonl'
    $scenarios = 'using','allocators','xws','xeproj','dynamic-configuration','loose','outside-workspace','multi-root','nested-topology'
    $lines = @($scenarios | ForEach-Object { @{ runId = $id; scenario = $_ } | ConvertTo-Json -Compress })
    Set-Content -LiteralPath $path -Value $lines
    $valid = @(Read-EditorHosts $path $id)
    if (($valid -join ',') -cne (($scenarios | Sort-Object) -join ',')) { throw 'Valid host proof was rejected' }
    foreach ($invalid in @(
        ,@($lines[0..7])
        ,@($lines + $lines[0])
        ,@($lines[0..7] + $lines[8].Replace('development-host', 'installed-host'))
        ,@($lines[0..7] + $lines[8].Replace($id, [guid]::NewGuid().ToString()))
        ,@($lines[0..7] + 'Exit code: 0')
    )) {
        Set-Content -LiteralPath $path -Value $invalid
        try { $null = Read-EditorHosts $path $id } catch { continue }
        throw 'Invalid host proof was accepted'
    }
} finally { $directory.Delete($true) }
