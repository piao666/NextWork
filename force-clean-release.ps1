# Force clean release directory
$releasePath = ".\release"

Write-Host "Attempting to clean release directory..."

# Try multiple times
for ($i = 1; $i -le 5; $i++) {
    Write-Host "Attempt $i/5..."
    
    # Kill processes that might be using files
    Get-Process | Where-Object {
        $_.ProcessName -match "electron|app-builder|esbuild|node"
    } | Stop-Process -Force -ErrorAction SilentlyContinue
    
    Start-Sleep -Seconds 2
    
    # Try to delete
    if (Test-Path $releasePath) {
        Remove-Item -Path $releasePath -Recurse -Force -ErrorAction SilentlyContinue
        
        if (-not (Test-Path $releasePath)) {
            Write-Host "Successfully deleted release directory!" -ForegroundColor Green
            exit 0
        }
    } else {
        Write-Host "Release directory does not exist" -ForegroundColor Green
        exit 0
    }
}

Write-Host "Cannot delete release directory, please delete manually or restart computer" -ForegroundColor Red
exit 1
