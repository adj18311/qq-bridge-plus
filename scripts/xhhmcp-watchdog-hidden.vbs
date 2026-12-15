' Optional scheduled entry: no hard-coded install path, no automatic registration.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
base = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = fso.GetParentFolderName(base)
node = sh.ExpandEnvironmentStrings("%PORTBRIDGE_NODE_EXE%")
If node = "%PORTBRIDGE_NODE_EXE%" Then node = "node.exe"
If InStr(node, Chr(34)) > 0 Then WScript.Quit 2
q = Chr(34)
code = sh.Run(q & node & q & " " & q & fso.BuildPath(base, "xhhmcp-watchdog.mjs") & q & " --check", 0, True)
WScript.Quit code
