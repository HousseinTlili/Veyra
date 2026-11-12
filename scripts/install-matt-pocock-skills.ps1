$ErrorActionPreference = "Stop"

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$temporaryRoot = Join-Path ([System.IO.Path]::GetTempPath()) ("veyra-matt-skills-" + [guid]::NewGuid().ToString("N"))
$upstream = Join-Path $temporaryRoot "skills"
$destinationRoot = Join-Path $repoRoot ".agents\skills"

$selected = @(
    "skills\engineering\setup-matt-pocock-skills",
    "skills\engineering\ask-matt",
    "skills\engineering\wayfinder",
    "skills\engineering\grill-with-docs",
    "skills\engineering\to-spec",
    "skills\engineering\to-tickets",
    "skills\engineering\implement",
    "skills\engineering\retro",
    "skills\engineering\prototype",
    "skills\engineering\diagnosing-bugs",
    "skills\engineering\research",
    "skills\engineering\tdd",
    "skills\engineering\domain-modeling",
    "skills\engineering\codebase-design",
    "skills\engineering\code-review",
    "skills\productivity\grilling",
    "skills\productivity\handoff",
    "skills\productivity\writing-for-agents",
    "skills\productivity\wait-what"
)

try {
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
        throw "Git is required. Install Git, then rerun this script."
    }

    New-Item -ItemType Directory -Force -Path $temporaryRoot | Out-Null
    git clone --depth 1 https://github.com/mattpocock/skills.git $upstream
    if ($LASTEXITCODE -ne 0) { throw "Could not clone the upstream skills repository." }

    New-Item -ItemType Directory -Force -Path $destinationRoot | Out-Null

    foreach ($relative in $selected) {
        $source = Join-Path $upstream $relative
        $name = Split-Path $relative -Leaf
        $destination = Join-Path $destinationRoot $name

        if (-not (Test-Path (Join-Path $source "SKILL.md"))) {
            throw "Expected SKILL.md not found: $relative"
        }
        if (Test-Path $destination) {
            throw "Destination already exists; refusing to overwrite: $destination. Compare it manually first."
        }

        Copy-Item -Path $source -Destination $destination -Recurse
        Write-Host "Installed $name"
    }

    $licenseDirectory = Join-Path $destinationRoot "THIRD_PARTY_LICENSES"
    New-Item -ItemType Directory -Force -Path $licenseDirectory | Out-Null
    Copy-Item (Join-Path $upstream "LICENSE") (Join-Path $licenseDirectory "Matt-Pocock-skills-MIT-LICENSE")

    Write-Host ""
    Write-Host "Finished copying selected skills to .agents/skills."
    Write-Host "Restart or refresh Antigravity, then verify that the skills appear in its available skills list."
}
finally {
    if (Test-Path $temporaryRoot) {
        Remove-Item $temporaryRoot -Recurse -Force
    }
}
