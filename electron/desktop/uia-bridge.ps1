# Desktop UI Automation bridge (long-running, newline-delimited JSON over stdin/stdout)
#
# Constraints this file must respect:
#   1. PURE ASCII ONLY. Windows PowerShell 5.1 reads .ps1 files using the ANSI
#      codepage (GBK on zh-CN). Any non-ASCII byte in this file breaks parsing
#      with "UnexpectedToken" / "string is missing the terminator".
#      All Chinese text must travel inside the JSON payload from Node instead.
#   2. UTF-8 on BOTH pipes, set up explicitly below. Never rely on
#      [Console]::OutputEncoding, which defaults to the OEM codepage.
#   3. Never build a command line out of caller data. Callers only send JSON
#      objects here; nothing is eval'd.
#
# Protocol
#   in : {"id":1,"op":"windows"}
#   out: {"id":1,"ok":true,"data":{...}}
#   out: {"id":1,"ok":false,"error":"..."}

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 2.0

Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase

$script:AE = [System.Windows.Automation.AutomationElement]
$script:TS = [System.Windows.Automation.TreeScope]
$script:CT = [System.Windows.Automation.ControlType]

# Win32 helpers: only foreground activation and scoped keystrokes.
# There is no global hook, no input capture, and no synthetic mouse movement.
if (-not ('MbDesktopNative' -as [type])) {
  Add-Type -Namespace MbDesktop -Name Native -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool SetForegroundWindow(System.IntPtr hWnd);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool ShowWindow(System.IntPtr hWnd, int nCmdShow);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern bool IsIconic(System.IntPtr hWnd);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, System.UIntPtr dwExtraInfo);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern System.IntPtr GetForegroundWindow();
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern uint GetWindowThreadProcessId(System.IntPtr hWnd, System.IntPtr lpdwProcessId);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern System.IntPtr GetKeyboardLayout(uint idThread);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern System.IntPtr LoadKeyboardLayout(string pwszKLID, uint flags);
[System.Runtime.InteropServices.DllImport("user32.dll")]
public static extern System.IntPtr ActivateKeyboardLayout(System.IntPtr hkl, uint flags);
'@
}

function Get-Field($obj, $name, $default) {
  # StrictMode 2.0 throws on missing properties; every optional field goes through here.
  if ($null -eq $obj) { return $default }
  $p = $obj.PSObject.Properties[$name]
  if ($null -eq $p) { return $default }
  $v = $p.Value
  if ($null -eq $v) { return $default }
  return $v
}

function Write-Line($obj) {
  $json = $obj | ConvertTo-Json -Depth 12 -Compress
  $script:out.WriteLine($json)
  $script:out.Flush()
}

function Get-Prop($el, $name) {
  # UIA property access can throw when a provider goes away mid-walk.
  # Dynamic member access ($el.Current.$name) is not allowed on some providers
  # under StrictMode, so go through PSObject.Properties explicitly.
  try {
    $ci = $el.Current
    $prop = $ci.PSObject.Properties[$name]
    if ($null -eq $prop) { return $null }
    return $prop.Value
  } catch { return $null }
}

function Get-Hwnd($el) {
  try { return [int64]$el.Current.NativeWindowHandle } catch { return 0 }
}

function New-PropCond($property, $value) {
  return (New-Object System.Windows.Automation.PropertyCondition($property, $value))
}

function Resolve-ControlType($name) {
  if (-not $name) { return $null }
  switch ($name) {
    'Window'      { return $script:CT::Window }
    'Pane'        { return $script:CT::Pane }
    'Document'    { return $script:CT::Document }
    'Edit'        { return $script:CT::Edit }
    'Button'      { return $script:CT::Button }
    'Text'        { return $script:CT::Text }
    'List'        { return $script:CT::List }
    'ListItem'    { return $script:CT::ListItem }
    'MenuItem'    { return $script:CT::MenuItem }
    'MenuBar'     { return $script:CT::MenuBar }
    'Tab'         { return $script:CT::Tab }
    'TabItem'     { return $script:CT::TabItem }
    'ComboBox'    { return $script:CT::ComboBox }
    'CheckBox'    { return $script:CT::CheckBox }
    'ScrollBar'   { return $script:CT::ScrollBar }
    'StatusBar'   { return $script:CT::StatusBar }
    'ToolBar'     { return $script:CT::ToolBar }
    'SplitButton' { return $script:CT::SplitButton }
    'Group'       { return $script:CT::Group }
    'Tree'        { return $script:CT::Tree }
    'TreeItem'    { return $script:CT::TreeItem }
    'Hyperlink'   { return $script:CT::Hyperlink }
    'Image'       { return $script:CT::Image }
    default       { return $null }
  }
}

function Get-TypeName($el) {
  $ct = Get-Prop $el 'ControlType'
  if ($null -eq $ct) { return '' }
  return ($ct.ProgrammaticName -replace '^ControlType\.', '')
}

function Test-Match($el, $match) {
  if ($null -eq $match) { return $true }
  $mHwnd = Get-Field $match 'hwnd' $null
  $mClass = Get-Field $match 'className' ''
  $mAid = Get-Field $match 'automationId' ''
  $mName = Get-Field $match 'name' ''
  $mMode = Get-Field $match 'nameMode' 'exact'
  $mType = Get-Field $match 'controlType' ''

  # G-02 双绑定：hwnd 命中后不再直接 return，而是继续校验 className。
  # Windows 会复用已关闭窗口的句柄；若句柄已指向另一个应用的窗口，类名不符即拒绝。
  # 客户端 assertAllowedWindow 已强制 hwnd 必须搭配允许清单内的 className。
  if ($null -ne $mHwnd -and [int64]$mHwnd -ne 0) {
    if ((Get-Hwnd $el) -ne [int64]$mHwnd) { return $false }
    if ($mClass -ne '' -and (Get-Prop $el 'ClassName') -ne $mClass) { return $false }
    # 类名校验通过后，其余条件（名称/控件类型）若也给出则一并按 AND 应用
  }

  if ($mClass -ne '') {
    if ((Get-Prop $el 'ClassName') -ne $mClass) { return $false }
  }
  if ($mAid -ne '') {
    if ((Get-Prop $el 'AutomationId') -ne $mAid) { return $false }
  }
  if ($mName -ne '') {
    $n = Get-Prop $el 'Name'
    if ($n -ne $mName) {
      if ($mMode -eq 'contains') {
        if (-not (('' + $n) -like ('*' + $mName + '*'))) { return $false }
      } elseif ($mMode -eq 'prefix') {
        if (-not (('' + $n) -like ($mName + '*'))) { return $false }
      } else {
        return $false
      }
    }
  }
  if ($mType -ne '') {
    if ((Get-TypeName $el) -ne $mType) { return $false }
  }
  return $true
}

function Find-TopWindows($match) {
  # @() is essential: returning a single element would unroll the array and the
  # caller's .Count would then fail (or worse, silently address element 0 as a window).
  $out = @()
  $kids = $script:AE::RootElement.FindAll($script:TS::Children, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($k in $kids) {
    if (Test-Match $k $match) { $out += $k }
  }
  return ,$out
}

function Find-One($scope, $match, $which) {
  # Find the first descendant matching the spec. 'which' supports nth occurrence
  # so callers can address the 2nd "Edit" without inventing an id scheme.
  $cond = [System.Windows.Automation.Condition]::TrueCondition
  $mType = Get-Field $match 'controlType' ''
  if ($mType -ne '') {
    $ct = Resolve-ControlType $mType
    if ($null -ne $ct) { $cond = New-PropCond $script:AE::ControlTypeProperty $ct }
  }
  $all = $scope.FindAll($script:TS::Descendants, $cond)
  $n = 0
  foreach ($el in $all) {
    if (-not (Test-Match $el $match)) { continue }
    $n++
    if ($n -eq $which) { return $el }
  }
  return $null
}

function Get-Tree($rootEl, $maxNodes, $maxDepth) {
  $rows = New-Object System.Collections.ArrayList
  $walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue(@($rootEl, 0))
  $count = 0
  while ($queue.Count -gt 0 -and $count -lt $maxNodes) {
    $item = $queue.Dequeue()
    $node = $item[0]
    $depth = $item[1]
    $count++
    $null = $rows.Add([ordered]@{
      index        = $count
      depth        = $depth
      type         = (Get-TypeName $node)
      name         = (Get-Prop $node 'Name')
      automationId = (Get-Prop $node 'AutomationId')
      className    = (Get-Prop $node 'ClassName')
      enabled      = (Get-Prop $node 'IsEnabled')
      isPassword   = (Get-Prop $node 'IsPassword')
    })
    if ($depth -ge $maxDepth) { continue }
    $child = $walker.GetFirstChild($node)
    while ($null -ne $child -and $count -lt $maxNodes) {
      $queue.Enqueue(@($child, ($depth + 1)))
      $child = $walker.GetNextSibling($child)
    }
  }
  return ,$rows
}

function Get-Rect($el) {
  $r = $null
  try { $r = $el.Current.BoundingRectangle } catch { return $null }
  if ($null -eq $r) { return $null }
  return [ordered]@{ x = $r.X; y = $r.Y; w = $r.Width; h = $r.Height }
}

function Focus-Element($el) {
  $hwnd = Get-Hwnd $el
  if ($hwnd -ne 0) {
    [void][MbDesktop.Native]::ShowWindow([System.IntPtr]$hwnd, 9)  # SW_RESTORE
    [void][MbDesktop.Native]::SetForegroundWindow([System.IntPtr]$hwnd)
  }
  try {
    $tp = $null
    if ($el.TryGetCurrentPattern([System.Windows.Automation.TransformPattern]::Pattern, [ref]$tp)) {
      if ($tp.Current.CanMove) { }
    }
  } catch {}
  try { $el.SetFocus() } catch {
    try {
      $ie = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ie)) { $ie.Invoke() }
    } catch {}
  }
}

function Send-Keys($vk, $mods) {
  $MOD_CONTROL = 0x11
  foreach ($m in @($mods)) {
    if ($m -eq 'ctrl') { [MbDesktop.Native]::keybd_event($MOD_CONTROL, 0, 0, [UIntPtr]::Zero) }
    if ($m -eq 'shift') { [MbDesktop.Native]::keybd_event(0x10, 0, 0, [UIntPtr]::Zero) }
    if ($m -eq 'alt') { [MbDesktop.Native]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero) }
  }
  [MbDesktop.Native]::keybd_event([byte]$vk, 0, 0, [UIntPtr]::Zero)
  Start-Sleep -Milliseconds 30
  [MbDesktop.Native]::keybd_event([byte]$vk, 0, 2, [UIntPtr]::Zero)   # KEYEVENTF_KEYUP
  foreach ($m in @($mods)) {
    if ($m -eq 'ctrl') { [MbDesktop.Native]::keybd_event($MOD_CONTROL, 0, 2, [UIntPtr]::Zero) }
    if ($m -eq 'shift') { [MbDesktop.Native]::keybd_event(0x10, 0, 2, [UIntPtr]::Zero) }
    if ($m -eq 'alt') { [MbDesktop.Native]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero) }
  }
}

function Invoke-Op($req) {
  $op = Get-Field $req 'op' ''
  $match = Get-Field $req 'match' $null

  switch ($op) {
    'ping' {
      return [ordered]@{ pong = $true; psVersion = $PSVersionTable.PSVersion.ToString() }
    }

    'windows' {
      $list = New-Object System.Collections.ArrayList
      $kids = $script:AE::RootElement.FindAll($script:TS::Children, [System.Windows.Automation.Condition]::TrueCondition)
      foreach ($k in $kids) {
        $null = $list.Add([ordered]@{
          pid       = (Get-Prop $k 'ProcessId')
          className = (Get-Prop $k 'ClassName')
          name      = (Get-Prop $k 'Name')
          hwnd      = (Get-Hwnd $k)
        })
      }
      return [ordered]@{ count = $list.Count; windows = $list }
    }

    'snapshot' {
      $win = $null
      $wins = Find-TopWindows $match
      if ($wins.Count -gt 0) { $win = $wins[0] }
      if ($null -eq $win) { throw ('window not found: ' + ($match | ConvertTo-Json -Compress)) }
      $max = 400
      $mn = Get-Field $req 'maxNodes' $null
      if ($null -ne $mn -and [int]$mn -gt 0) { $max = [int]$mn }
      $depth = 12
      $md = Get-Field $req 'maxDepth' $null
      if ($null -ne $md -and [int]$md -gt 0) { $depth = [int]$md }
      $rows = Get-Tree $win $max $depth
      return [ordered]@{
        title  = (Get-Prop $win 'Name')
        pid    = (Get-Prop $win 'ProcessId')
        hwnd   = (Get-Hwnd $win)
        rect   = (Get-Rect $win)
        nodes  = $rows
        total  = $rows.Count
      }
    }

    'getValue' {
      $win = $null
      $wins = Find-TopWindows (Get-Field $req 'window' $null)
      if ($wins.Count -gt 0) { $win = $wins[0] }
      if ($null -eq $win) { throw 'window not found' }
      $which = 1
      $w = Get-Field $req 'which' $null
      if ($null -ne $w -and [int]$w -gt 0) { $which = [int]$w }
      $el = Find-One $win $match $which
      if ($null -eq $el) { throw ('control not found: ' + ($match | ConvertTo-Json -Compress)) }
      $vp = $null
      if (-not $el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
        throw 'control does not expose ValuePattern'
      }
      $val = $vp.Current.Value
      return [ordered]@{
        type     = (Get-TypeName $el)
        name     = (Get-Prop $el 'Name')
        value    = $val
        length   = $val.Length
        codepoints = (Get-CodePointSummary $val)
      }
    }

    'setValue' {
      $win = $null
      $wins = Find-TopWindows (Get-Field $req 'window' $null)
      if ($wins.Count -gt 0) { $win = $wins[0] }
      if ($null -eq $win) { throw 'window not found' }
      $which = 1
      $w = Get-Field $req 'which' $null
      if ($null -ne $w -and [int]$w -gt 0) { $which = [int]$w }
      $el = Find-One $win $match $which
      if ($null -eq $el) { throw ('control not found: ' + ($match | ConvertTo-Json -Compress)) }
      $vp = $null
      if (-not $el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
        throw 'control does not expose ValuePattern'
      }
      $vp.SetValue([string](Get-Field $req 'value' ''))
      $sm = Get-Field $req 'settleMs' $null
      if ($null -ne $sm -and [int]$sm -gt 0) { Start-Sleep -Milliseconds ([int]$sm) }
      $readBack = $vp.Current.Value
      return [ordered]@{
        written      = ([string]$req.value).Length
        readBack     = $readBack
        readBackLen  = $readBack.Length
        codepoints   = (Get-CodePointSummary $readBack)
      }
    }

    'invoke' {
      $win = $null
      $wins = Find-TopWindows (Get-Field $req 'window' $null)
      if ($wins.Count -gt 0) { $win = $wins[0] }
      if ($null -eq $win) { throw 'window not found' }
      $which = 1
      $w = Get-Field $req 'which' $null
      if ($null -ne $w -and [int]$w -gt 0) { $which = [int]$w }
      $el = Find-One $win $match $which
      if ($null -eq $el) { throw ('control not found: ' + ($match | ConvertTo-Json -Compress)) }
      $done = $false
      $ip = $null
      if ($el.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) {
        $ip.Invoke(); $done = $true
      }
      if (-not $done) {
        $ep = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$ep)) {
          $ep.Expand(); $done = $true
        }
      }
      if (-not $done) {
        $sel = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$sel)) {
          $sel.Select(); $done = $true
        }
      }
      if (-not $done) { throw 'control supports none of Invoke / ExpandCollapse / SelectionItem' }
      $sm = Get-Field $req 'settleMs' $null
      if ($null -ne $sm -and [int]$sm -gt 0) { Start-Sleep -Milliseconds ([int]$sm) }
      return [ordered]@{ invoked = (Get-Prop $el 'Name'); type = (Get-TypeName $el) }
    }

    'focus' {
      $win = $null
      $wins = Find-TopWindows (Get-Field $req 'window' $null)
      if ($wins.Count -gt 0) { $win = $wins[0] }
      if ($null -eq $win) { throw 'window not found' }
      Focus-Element $win
      $sm = Get-Field $req 'settleMs' $null
      if ($null -ne $sm -and [int]$sm -gt 0) { Start-Sleep -Milliseconds ([int]$sm) }
      return [ordered]@{ focused = (Get-Prop $win 'Name'); hwnd = (Get-Hwnd $win) }
    }

    'key' {
      # Scoped keystroke. Same focus rule: re-activating the window would break
      # in-place renames, so focus is only taken when explicitly requested.
      $vk = [int](Get-Field $req 'vk' 0)
      $wantFocus = Get-Field $req 'focus' $false
      if ($wantFocus -and $req.window) {
        $wins = Find-TopWindows (Get-Field $req 'window' $null)
        if ($wins.Count -gt 0) { Focus-Element $wins[0]; Start-Sleep -Milliseconds 120 }
      }
      $mods = @()
      $mb = Get-Field $req 'mods' $null
      if ($null -ne $mb) { $mods = @($mb) }
      Send-Keys $vk $mods
      $sm = Get-Field $req 'settleMs' $null
      if ($null -ne $sm -and [int]$sm -gt 0) { Start-Sleep -Milliseconds ([int]$sm) }
      return [ordered]@{ sent = $true; vk = $vk; mods = $mods }
    }

    'type' {
      # Send literal text as keystrokes. Needed for in-place renames, where
      # Explorer turns the item into an edit box that exposes no Edit control.
      #
      # IMPORTANT: when the caller passes focus=$true we re-activate the window
      # first. That is wrong for an in-place rename: SetForegroundWindow steals
      # focus from the rename box and the keystrokes go nowhere. So default is
      # "do not touch focus", and callers that need it must ask explicitly.
      $wantFocus = Get-Field $req 'focus' $false
      if ($wantFocus -and $req.window) {
        $wins = Find-TopWindows (Get-Field $req 'window' $null)
        if ($wins.Count -gt 0) { Focus-Element $wins[0]; Start-Sleep -Milliseconds 150 }
      }
      $text = [string](Get-Field $req 'text' '')
      if ($text.Length -eq 0) { throw 'type: empty text' }

      # IME is the hazard here: with a Chinese IME active, "d1" can be composed
      # into a CJK character (observed: the folder ending up as "<CJK>-verified" instead of
      # "d1-verified"). Force the en-US keyboard layout for this window's thread
      # for the duration of the send, then restore it.
      $wm = $null
      try {
        $fg = [MbDesktop.Native]::GetForegroundWindow()
        $tid = [MbDesktop.Native]::GetWindowThreadProcessId($fg, [System.IntPtr]::Zero)
        $oldLayout = [MbDesktop.Native]::GetKeyboardLayout($tid)
        $en = [MbDesktop.Native]::LoadKeyboardLayout('00000409', 1)
        [void][MbDesktop.Native]::ActivateKeyboardLayout($en, 0)
      } catch {
        $oldLayout = [System.IntPtr]::Zero
      }

      try {
        Add-Type -AssemblyName System.Windows.Forms
        [System.Windows.Forms.SendKeys]::SendWait($text)
      } finally {
        if ($null -ne $oldLayout -and $oldLayout -ne [System.IntPtr]::Zero) {
          try { [void][MbDesktop.Native]::ActivateKeyboardLayout($oldLayout, 0) } catch {}
        }
      }
      $sm = Get-Field $req 'settleMs' $null
      if ($null -ne $sm -and [int]$sm -gt 0) { Start-Sleep -Milliseconds ([int]$sm) }
      return [ordered]@{ typed = $text.Length }
    }

    'selectAll' {
      # Ctrl+A inside whatever control currently has focus (rename box, address bar).
      # Same focus rule as 'type': only touch focus when explicitly asked, because
      # re-activating the window would pull focus out of the rename box.
      $wantFocus = Get-Field $req 'focus' $false
      if ($wantFocus -and $req.window) {
        $wins = Find-TopWindows (Get-Field $req 'window' $null)
        if ($wins.Count -gt 0) { Focus-Element $wins[0]; Start-Sleep -Milliseconds 120 }
      }
      Send-Keys 0x41 @('ctrl')
      $sm = Get-Field $req 'settleMs' $null
      if ($null -ne $sm -and [int]$sm -gt 0) { Start-Sleep -Milliseconds ([int]$sm) }
      return [ordered]@{ selected = $true }
    }

    'clipboard' {
      # Write text to the clipboard. Used to rename items: IME composition turns
      # typed ASCII into CJK (observed repeatedly), so we paste the name instead
      # of typing it. Clipboard is the only reliable channel under an active IME.
      $set = Get-Field $req 'set' $null
      if ($null -eq $set) {
        Add-Type -AssemblyName System.Windows.Forms
        return [ordered]@{ text = [System.Windows.Forms.Clipboard]::GetText() }
      }
      Add-Type -AssemblyName System.Windows.Forms
      $text = [string](Get-Field $req 'set' '')
      # STA is required for Clipboard access; the bridge runs in STA by default
      # with -NonInteractive, but guard anyway.
      [System.Windows.Forms.Clipboard]::SetText($text)
      return [ordered]@{ set = $text.Length }
    }

    'paste' {
      # Ctrl+V into the focused control (rename box / file view).
      $vk = Get-Field $req 'window' $null
      $wantFocus = Get-Field $req 'focus' $false
      if ($wantFocus -and $null -ne $vk) {
        $wins = Find-TopWindows $vk
        if ($wins.Count -gt 0) { Focus-Element $wins[0]; Start-Sleep -Milliseconds 150 }
      }
      Send-Keys 0x56 @('ctrl')
      $sm = Get-Field $req 'settleMs' $null
      if ($null -ne $sm -and [int]$sm -gt 0) { Start-Sleep -Milliseconds ([int]$sm) }
      return [ordered]@{ pasted = $true }
    }

    'menu' {
      # Expand a toolbar button, then invoke a menu item in the same window.
      # Explorer's "New" is a Button that also exposes ExpandCollapsePattern;
      # after Expand() the flyout items show up as MenuItem descendants of the
      # same CabinetWClass window, so there is no separate popup window to find.
      $wins = Find-TopWindows (Get-Field $req 'window' $null)
      if ($wins.Count -eq 0) { throw 'menu: window not found' }
      $win = $wins[0]
      $which = 1
      $wv = Get-Field $req 'which' $null
      if ($null -ne $wv -and [int]$wv -gt 0) { $which = [int]$wv }
      $btn = Find-One $win (Get-Field $req 'match' $null) $which
      if ($null -eq $btn) { throw 'menu: trigger not found' }

      $ep = $null
      if ($btn.TryGetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern, [ref]$ep)) {
        $ep.Expand()
      } else {
        $ip = $null
        if ($btn.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) { $ip.Invoke() }
        else { throw 'menu: trigger supports neither ExpandCollapse nor Invoke' }
      }
      Start-Sleep -Milliseconds ([int](Get-Field $req 'expandSettleMs' 700))

      $itemName = [string](Get-Field $req 'itemName' '')
      $mcond = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::MenuItem)
      $items = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $mcond)
      $hit = $null
      $names = @()
      foreach ($it in $items) {
        $n = Get-Prop $it 'Name'
        if ($n) { $names += $n }
        if ($n -eq $itemName -and $null -eq $hit) { $hit = $it }
      }
      if ($null -eq $hit) {
        throw ('menu: item not found [' + $itemName + '], available: ' + ($names -join ' | '))
      }
      $iip = $null
      if (-not $hit.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$iip)) {
        throw 'menu: item exposes no InvokePattern'
      }
      $iip.Invoke()
      Start-Sleep -Milliseconds ([int](Get-Field $req 'settleMs' 700))
      return [ordered]@{ item = $itemName; available = $names }
    }

    'close' {
      $wins = Find-TopWindows (Get-Field $req 'window' $null)
      if ($wins.Count -eq 0) { return [ordered]@{ closed = $false; reason = 'window not found' } }
      $win = $wins[0]
      $wp = $null
      if ($win.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$wp)) {
        $wp.Close()
        return [ordered]@{ closed = $true; via = 'WindowPattern' }
      }
      $hwnd = Get-Hwnd $win
      if ($hwnd -ne 0) {
        [void][MbDesktop.Native]::SetForegroundWindow([System.IntPtr]$hwnd)
        Send-Keys 0x73 @('alt')  # Alt+F4
        return [ordered]@{ closed = $true; via = 'Alt+F4' }
      }
      throw 'cannot close window'
    }
  }

  throw ('unknown op: ' + $op)
}

function Get-CodePointSummary($text) {
  # Line endings are the interesting part: Notepad normalises everything to a
  # single CR (0x0D), not CRLF. Callers compare on this summary, not raw text.
  $b = [System.Text.Encoding]::UTF8.GetBytes($text)
  $crlf = 0; $lfOnly = 0; $crOnly = 0
  for ($i = 0; $i -lt $b.Length; $i++) {
    if ($b[$i] -eq 13) {
      if ($i + 1 -lt $b.Length -and $b[$i + 1] -eq 10) { $crlf++; $i++ } else { $crOnly++ }
    } elseif ($b[$i] -eq 10) { $lfOnly++ }
  }
  return [ordered]@{ bytes = $b.Length; crlf = $crlf; cr = $crOnly; lf = $lfOnly }
}

# ---- main loop -------------------------------------------------------------

$script:in = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), [System.Text.UTF8Encoding]::new($false))
$script:out = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), [System.Text.UTF8Encoding]::new($false))
$script:out.AutoFlush = $true

while ($true) {
  $line = $script:in.ReadLine()
  if ($null -eq $line) { break }
  $line = $line.Trim()
  if ($line.Length -eq 0) { continue }
  # Explicit quit: stdin EOF alone is unreliable here. When Node calls
  # stdin.end() the blocking ReadLine does not always observe EOF promptly,
  # so the client sends this op first and only falls back to kill.
  if ($line.Contains('quit')) { break }

  $id = 0
  try {
    $req = $line | ConvertFrom-Json
    $id = Get-Field $req 'id' 0
    $data = Invoke-Op $req
    Write-Line ([ordered]@{ id = $id; ok = $true; data = $data })
  } catch {
    $msg = $_.Exception.Message
    $where = ''
    try {
      if ($_.InvocationInfo -and $_.InvocationInfo.ScriptLineNumber) {
        $where = ' @line ' + $_.InvocationInfo.ScriptLineNumber + ': ' + ('' + $_.InvocationInfo.Line).Trim()
      }
    } catch {}
    $full = $msg + $where
    if ($full.Length -gt 400) { $full = $full.Substring(0, 400) }
    Write-Line ([ordered]@{ id = $id; ok = $false; error = $full })
  }
}
