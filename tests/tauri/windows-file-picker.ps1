param([int]$AppProcessId, [string]$Title, [string]$File)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationTypes, UIAutomationClient
$element = [Windows.Automation.AutomationElement]
$scope = [Windows.Automation.TreeScope]
function Property($Property, $Value) { [Windows.Automation.PropertyCondition]::new($Property, $Value) }

$window = [Windows.Automation.AndCondition]::new([Windows.Automation.Condition[]]@(
    (Property $element::ProcessIdProperty $AppProcessId),
    (Property $element::ClassNameProperty '#32770'),
    (Property $element::NameProperty $Title)
))
$filename = Property $element::AutomationIdProperty '1148'
$edit = Property $element::ControlTypeProperty ([Windows.Automation.ControlType]::Edit)
$open = Property $element::AutomationIdProperty '1'
$limit = (Get-Date).AddSeconds(15)
do {
    $dialog = $element::RootElement.FindFirst($scope::Children, $window)
    if ($dialog) {
        $field = $dialog.FindFirst($scope::Descendants, $filename)
        $button = $dialog.FindFirst($scope::Descendants, $open)
        if ($field -and $button) {
            if ($field.Current.ControlType -ne [Windows.Automation.ControlType]::Edit) {
                $field = $field.FindFirst($scope::Descendants, $edit)
            }
            if ($field) {
                $field.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($File)
                $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
                exit 0
            }
        }
    }
    Start-Sleep -Milliseconds 150
} while ((Get-Date) -lt $limit)
throw "Could not select a file in the native picker for process $AppProcessId"
