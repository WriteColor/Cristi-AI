$sig = '[DllImport(\"user32.dll\")] public static extern bool ShowWindowAsync(IntPtr hWnd, int nCmdShow);'  
$type = Add-Type -MemberDefinition $sig -Name Win32 -Namespace Win32Functions -PassThru  
$hwnd = (Get-Process explorer).MainWindowHandle | Where-Object {$_ -ne 0} | Select-Object -First 1  
$type::ShowWindowAsync($hwnd, 9) 
