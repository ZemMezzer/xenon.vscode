function Get-EditorGates {
    'prepare', 'vocabulary', 'grammar', 'unit', 'validators', 'coverage', 'development-host', 'package', 'installed-host'
}

function Get-EditorUnitTests {
    'extension manifest wires the production bundle and required contributions',
    'lexical execution report identifies the grammar, input fixture and executed queries',
    'editor diagnostics wait through a stale notification and a delayed VS Code collection update'
}

function Get-EditorValidatorTests {
    'editor evidence belongs to the document, request and extension-host run that produced it',
    'scope results bind the exact grammar and every fixture, including executed checks without a match',
    'missing editor evidence and a broken shared contract cannot pass editor validation',
    'a changed TextMate grammar is rejected by the extension',
    'incompatible compiler vocabulary is rejected by the extension',
    'missing, duplicated and foreign Extension Host evidence is rejected'
}

function Read-EditorTap([string]$Path, [string[]]$Required) {
    $lines = [IO.File]::ReadAllLines($Path)
    $counts = @($lines -cmatch '^# tests [1-9]\d*$')
    if ($counts.Count -ne 1) { throw 'Expected one nonempty TAP test plan' }
    $total = [int]($counts[0].Substring(8))
    foreach ($counter in @("pass $total", 'fail 0', 'cancelled 0', 'skipped 0', 'todo 0')) {
        if ($lines -cnotcontains "# $counter") { throw "Incomplete TAP evidence: $counter" }
    }
    foreach ($title in $Required) {
        if (-not ($lines -cmatch ('^ok \d+ - ' + [regex]::Escape($title) + '$'))) {
            throw "Missing editor regression: $title"
        }
    }
    return $total
}

function Read-EditorHosts([string]$Path, [string]$RunId) {
    $required = 'using','allocators','xws','xeproj','dynamic-configuration','loose','outside-workspace','multi-root','nested-topology'
    $scenarios = [Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($line in [IO.File]::ReadAllLines($Path)) {
        $row = $line | ConvertFrom-Json -AsHashtable -ErrorAction Stop
        if ($row.runId -cne $RunId -or $row.scenario -isnot [string] -or
            $row.scenario -cnotmatch '^[a-z0-9]+(?:-[a-z0-9]+)*$' -or !$scenarios.Add($row.scenario)) {
            throw "Invalid host receipt in $Path"
        }
    }
    foreach ($name in $required) {
        if (!$scenarios.Contains($name)) { throw "Missing Extension Host scenario: $name" }
    }
    return $scenarios | Sort-Object
}

function Assert-EditorEvidence([string]$Directory, [string]$Compiler) {
    $summary = Get-Content (Join-Path $Directory 'summary.json') -Raw | ConvertFrom-Json -AsHashtable
    $id = Split-Path $Directory -Leaf
    $extension = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
    $extensionRevision = & git -C $extension rev-parse HEAD
    $manifest = Get-Content (Join-Path $extension 'package.json') -Raw | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or $extensionRevision -cne $summary.extension -or $manifest.version -cne $summary.version) {
        throw 'Extension source or version differs from recorded validation'
    }
    $expected = (Get-Content (Join-Path $PSScriptRoot 'compiler-revision.txt') -Raw).Trim()
    $actual = & git -C $Compiler rev-parse HEAD
    if ($LASTEXITCODE -ne 0 -or $actual -cne $expected -or $summary.compiler -cne $expected -or
        $id -cne ([guid]$id).ToString() -or $summary.runId -cne $id -or $summary.scope -cne 'vscode' -or
        $summary.state -cne 'PASS' -or !$summary.started -or !$summary.finished) {
        throw 'Wrong compiler, run identity or validation outcome'
    }
    $names = @(Get-EditorGates)
    if ($summary.gates.Count -ne $names.Count) { throw 'Incomplete editor validation' }
    foreach ($name in $names) {
        $gate = $summary.gates[$name]
        if ($gate.state -cne 'PASS' -or !$gate.started -or !$gate.finished -or
            [DateTimeOffset]$gate.started -lt [DateTimeOffset]$summary.started -or
            [DateTimeOffset]$gate.finished -lt [DateTimeOffset]$gate.started -or
            [DateTimeOffset]$gate.finished -gt [DateTimeOffset]$summary.finished -or
            !(Test-Path -LiteralPath (Join-Path $Directory "$name.log") -PathType Leaf)) { throw "Invalid gate: $name" }
    }
    $unit = Read-EditorTap (Join-Path $Directory 'unit.log') @(Get-EditorUnitTests)
    $validators = Read-EditorTap (Join-Path $Directory 'validators.log') @(Get-EditorValidatorTests)
    if ($unit -ne $summary.gates.unit.passed -or $validators -ne $summary.gates.validators.passed) { throw 'TAP counts changed' }
    foreach ($name in 'development-host', 'installed-host') {
        $scenarios = @(Read-EditorHosts (Join-Path $Directory "$name.jsonl") "$id/$name")
        if (($scenarios -join ',') -cne ($summary.gates[$name].scenarios -join ',')) { throw "Incomplete receipts: $name" }
    }
    $package = Get-FileHash (Join-Path $Directory 'extension.vsix') -Algorithm SHA256
    if ($package.Hash -cne $summary.gates.package.sha256) { throw 'Tested VSIX changed' }
    $report = Join-Path $Directory 'coverage.json'
    $started = ([DateTimeOffset]$summary.gates.coverage.started).ToString('o')
    & node (Join-Path $PSScriptRoot 'check-editor-report.mjs') $Compiler $report $started $id
    if ($LASTEXITCODE -ne 0) { throw 'Invalid editor coverage evidence' }
}
