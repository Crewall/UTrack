@echo off
rem Allows phones on the network to reach the server (TCP port 8765).
rem Right-click and choose "Run as administrator".
net session >nul 2>&1
if errorlevel 1 (
  echo This needs administrator rights: right-click firewall-allow.bat and choose "Run as administrator".
  pause
  exit /b 1
)
netsh advfirewall firewall delete rule name="UTrack server (TCP 8765)" >nul 2>&1
netsh advfirewall firewall add rule name="UTrack server (TCP 8765)" dir=in action=allow protocol=TCP localport=8765 profile=any
if errorlevel 1 (
  echo Could not add the rule. On a company PC this may be blocked by policy - ask IT to allow inbound TCP 8765.
) else (
  echo Done. Phones on the same network can now reach this PC on port 8765.
)
pause
