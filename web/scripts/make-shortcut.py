"""Build the "Save to OpenStudy" Shortcut (spec 20).

    python3 scripts/make-shortcut.py https://openstudy-psi.vercel.app "/tmp/unsigned.shortcut"
    shortcuts sign --mode anyone --input /tmp/unsigned.shortcut --output "public/shortcuts/Save to OpenStudy.shortcut"

Two actions: URL-encode the shared text (or the clipboard when run with no input), then open
<origin>/app/excerpt#t=<text>. The fragment never reaches the server. Shows in the share sheet
(iPhone, iPad) and as a Quick Action (Mac).
"""
import plistlib
import sys
import uuid

origin, out = sys.argv[1].rstrip("/"), sys.argv[2]
enc = str(uuid.uuid4()).upper()
prefix = f"{origin}/app/excerpt#t="
token = lambda string, attachments: {"Value": {"attachmentsByRange": attachments, "string": string}, "WFSerializationType": "WFTextTokenString"}
workflow = {
    "WFWorkflowActions": [
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.urlencode",
            "WFWorkflowActionParameters": {"UUID": enc, "WFEncodeMode": "Encode", "WFInput": token("￼", {"{0, 1}": {"Type": "ExtensionInput"}})},
        },
        {
            "WFWorkflowActionIdentifier": "is.workflow.actions.openurl",
            "WFWorkflowActionParameters": {
                "WFInput": token(prefix + "￼", {f"{{{len(prefix)}, 1}}": {"OutputName": "URL Encoded Text", "OutputUUID": enc, "Type": "ActionOutput"}})
            },
        },
    ],
    "WFWorkflowClientVersion": "2607.0.2",
    "WFWorkflowMinimumClientVersion": 900,
    "WFWorkflowMinimumClientVersionString": "900",
    "WFWorkflowHasShortcutInputVariables": True,
    "WFWorkflowHasOutputFallback": False,
    "WFWorkflowIcon": {"WFWorkflowIconStartColor": 463140863, "WFWorkflowIconGlyphNumber": 59511},
    "WFWorkflowImportQuestions": [],
    "WFWorkflowInputContentItemClasses": ["WFStringContentItem", "WFRichTextContentItem"],
    "WFWorkflowNoInputBehavior": {"Name": "WFWorkflowNoInputBehaviorGetClipboard", "Parameters": {}},
    "WFWorkflowOutputContentItemClasses": [],
    "WFWorkflowTypes": ["ActionExtension", "QuickActions"],
    "WFQuickActionSurfaces": [],
}
with open(out, "wb") as f:
    plistlib.dump(workflow, f, fmt=plistlib.FMT_BINARY)
print("wrote", out)
