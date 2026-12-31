# Starts the backend in staff email OTP mode (password login and demo seeding are disabled).
# Run from the backend folder:  .\start_otp.ps1
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot

# A random signing secret is generated once and kept in a local file (do not share or commit it).
$secretFile = Join-Path $PSScriptRoot '.hms_secret'
if (-not (Test-Path $secretFile)) {
    $bytes = New-Object byte[] 48
    [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    [Convert]::ToBase64String($bytes) | Set-Content -Path $secretFile -NoNewline -Encoding ascii
}

$env:HMS_AUTH_MODE = 'supabase'
$env:HMS_SECRET = (Get-Content $secretFile -Raw).Trim()
$env:SUPABASE_URL = 'https://iyaooiodfhzpevxsildl.supabase.co'
$env:SUPABASE_ANON_KEY = 'sb_publishable_ayV8DCyPcGbrqGedNZ4B0g_DbY-971D'

& ..\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
