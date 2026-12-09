[CmdletBinding()]
param([Parameter(Mandatory)][string]$Compiler)

$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false
. (Join-Path $PSScriptRoot 'editor-evidence.ps1')
$extension = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$compilerPath = (Resolve-Path -LiteralPath $Compiler).Path
$managed = Join-Path $compilerPath 'xenon'
$npm = if ($IsWindows) { 'npm.cmd' } else { 'npm' }
$runId = [guid]::NewGuid().ToString()
$root = New-Item -ItemType Directory -Force -Path (Join-Path $extension 'coverage/editor')
$directory = (New-Item -ItemType Directory -Path (Join-Path $root.FullName $runId)).FullName
$summaryPath = Join-Path $directory 'summary.json'
$gates = [ordered]@{}
foreach ($name in Get-EditorGates) { $gates[$name] = [ordered]@{ state = 'NOT_RUN' } }
$summary = [ordered]@{
    scope = 'vscode'; runId = $runId; started = [DateTimeOffset]::UtcNow.ToString('o'); state = 'NOT_RUN'; gates = $gates
}

function Save-Summary {
    $summary | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath "$summaryPath.tmp" -Encoding utf8
    [IO.File]::Move("$summaryPath.tmp", $summaryPath, $true)
}
function Invoke-Gate([string]$Name, [scriptblock]$Action) {
    $gate = $gates[$Name]
    $log = Join-Path $directory "$Name.log"
    $null = New-Item -ItemType File -Path $log
    $gate.started = [DateTimeOffset]::UtcNow.ToString('o')
    Save-Summary
    Write-Host "Running $Name ($log)"
    try {
        & $Action
        $gate.state = 'PASS'
    } catch {
        $gate.state = 'FAIL'
        $gate.error = $_.Exception.Message
        Add-Content -LiteralPath $log -Value $gate.error
        throw
    } finally {
        $gate.finished = [DateTimeOffset]::UtcNow.ToString('o')
        Save-Summary
    }
}
function Invoke-Check([string]$Command, [string[]]$Arguments) {
    & $Command @Arguments 2>&1 | Tee-Object -FilePath $log -Append | Out-Host
    if ($LASTEXITCODE -ne 0) { throw "$Command $Arguments exited with code $LASTEXITCODE" }
}
function Invoke-HostSuite([string]$Name, [string]$Script) {
    Invoke-Gate $Name {
        $env:XENON_TEST_RUN_ID = "$runId/$Name"
        $env:XENON_TEST_INTEGRATION_REPORT = Join-Path $directory "$Name.jsonl"
        Invoke-Check node @($Script)
        $gate.scenarios = @(Read-EditorHosts $env:XENON_TEST_INTEGRATION_REPORT $env:XENON_TEST_RUN_ID)
    }
}

$saved = @{}
$settings = @('XENON_COMPILER_ROOT','XENON_TEST_EXECUTABLE','XENON_TEST_ONLY_SCENARIO','XENON_TEST_INSTALLED',
    'XENON_TEST_VSCODE_VERSION','XENON_TEST_VSIX','XENON_TEST_INTEGRATION_REPORT','XENON_TEST_RUN_ID',
    'XENON_FEATURE_RESULTS','XENON_FEATURE_COLLECT_ONLY','XENON_FEATURE_RUN_ID','XENON_FEATURE_INPUT_HASH',
    'XENON_COVERAGE_JOURNAL','XENON_COVERAGE_FIXTURE','XENON_COVERAGE_OUTPUT','NODE_OPTIONS','NODE_TEST_NAME_PATTERN')
Push-Location -LiteralPath $extension
try {
    foreach ($key in $settings) {
        $saved[$key] = [Environment]::GetEnvironmentVariable($key)
        Remove-Item -LiteralPath "Env:$key" -ErrorAction SilentlyContinue
    }
    $env:XENON_COMPILER_ROOT = $compilerPath
    Invoke-Gate 'prepare' {
        $expected = (Get-Content (Join-Path $PSScriptRoot 'compiler-revision.txt') -Raw).Trim()
        $summary.compiler = & git -C $compilerPath rev-parse HEAD
        if ($LASTEXITCODE -ne 0 -or $expected -cnotmatch '^[a-f0-9]{40}$' -or $summary.compiler -cne $expected) {
            throw "Expected compiler $expected, got $($summary.compiler)"
        }
        $summary.extension = & git -C $extension rev-parse HEAD
        if ($LASTEXITCODE -ne 0) { throw 'Could not resolve extension revision' }
        $summary.version = (Get-Content package.json -Raw | ConvertFrom-Json).version
        Push-Location -LiteralPath $managed
        try {
            $cli = 'src/Xenon.Cli/Xenon.Cli.csproj'
            Invoke-Check dotnet @('build', $cli, '-c', 'Release', '-m:1')
            $target = & dotnet msbuild $cli '-getProperty:TargetPath' '-p:Configuration=Release'
            if ($LASTEXITCODE -ne 0) { throw 'Could not locate the built Xenon CLI' }
            $targetPath = (Resolve-Path -LiteralPath ($target -join "`n").Trim()).Path
            $appHost = [IO.Path]::GetFileNameWithoutExtension($targetPath)
            if ($IsWindows) { $appHost += '.exe' }
            $bin = Split-Path $targetPath -Parent
            $env:XENON_TEST_EXECUTABLE = (Resolve-Path -LiteralPath (Join-Path $bin $appHost)).Path
            $properties = & dotnet msbuild tests/Xenon.Compiler.Tests/Xenon.Compiler.Tests.csproj '-p:Configuration=Release' '-getProperty:XenonLLVMRuntimeDirectory,XenonLLVMRuntimeName'
            if ($LASTEXITCODE -ne 0) { throw 'Could not locate the compiler runtime' }
            $runtime = (($properties -join "`n") | ConvertFrom-Json).Properties
            if (!$runtime.XenonLLVMRuntimeName) { throw 'No patched LLVM runtime is configured for this host' }
            $source = Get-Item -LiteralPath (Join-Path $runtime.XenonLLVMRuntimeDirectory $runtime.XenonLLVMRuntimeName)
            $destination = Join-Path $bin $runtime.XenonLLVMRuntimeName
            $hash = (Get-FileHash -LiteralPath $source.FullName).Hash
            if (!(Test-Path -LiteralPath $destination) -or (Get-FileHash -LiteralPath $destination).Hash -ne $hash) {
                Copy-Item -LiteralPath $source.FullName -Destination $destination
            }
        } finally { Pop-Location }
        Invoke-Check $npm @('run','compile')
        Invoke-Check $npm @('run','compile-tests')
    }
    Invoke-Gate 'vocabulary' { Invoke-Check $npm @('run','check:vocabulary') }
    Invoke-Gate 'grammar' { Invoke-Check $npm @('run','check:grammar') }
    Invoke-Gate 'unit' {
        $env:NODE_OPTIONS = '--test-reporter=tap'
        try { Invoke-Check $npm @('run','test:unit') }
        finally { Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue }
        $gate.passed = Read-EditorTap $log @('extension manifest wires the production bundle and required contributions')
    }
    Invoke-Gate 'validators' {
        Invoke-Check node @('--test','--test-reporter=tap','engineering/*.test.mjs')
        $gate.passed = Read-EditorTap $log @(Get-EditorValidatorTests)
    }
    Invoke-Gate 'coverage' {
        $report = Join-Path $directory 'coverage.json'
        Invoke-Check node @('engineering/feature-coverage.mjs', $compilerPath, $report, $runId)
        Invoke-Check node @('engineering/check-editor-report.mjs', $compilerPath, $report, $gate.started, $runId)
    }
    Invoke-HostSuite 'development-host' 'dist-test/runDevelopmentTest.js'
    Invoke-Gate 'package' {
        $env:XENON_TEST_VSIX = Join-Path $directory 'extension.vsix'
        Invoke-Check $npm @('run','package','--','--out',$env:XENON_TEST_VSIX)
        $gate.sha256 = (Get-FileHash -LiteralPath $env:XENON_TEST_VSIX -Algorithm SHA256).Hash
        Invoke-Check $npm @('run','compile-tests')
    }
    Invoke-HostSuite 'installed-host' 'dist-test/runInstalledTest.js'
    $summary.state = 'PASS'
    $summary.finished = [DateTimeOffset]::UtcNow.ToString('o')
    Save-Summary
    Assert-EditorEvidence $directory $compilerPath
} catch {
    $summary.state = 'FAIL'
    throw
} finally {
    foreach ($key in $saved.Keys) { [Environment]::SetEnvironmentVariable($key, $saved[$key]) }
    Pop-Location
    $summary.finished = [DateTimeOffset]::UtcNow.ToString('o')
    Save-Summary
    Write-Host "Editor validation $($summary.state): $summaryPath"
}
