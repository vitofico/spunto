"""A green task with a skipped or absent disposable-server case is not a pass."""

from pathlib import Path
import sys
import xml.etree.ElementTree as ET

cases = [
    case
    for report in Path(sys.argv[1]).glob("TEST-*.xml")
    for case in ET.parse(report).iter("testcase")
    if case.get("classname", "").endswith(".RealServerIntegrationTest")
    and case.get("name", "").startswith("offlineEditsMergeAndRestoreAgainstDisposableServer")
]
if len(cases) != 1 or any(cases[0].find(tag) is not None for tag in ("skipped", "failure", "error")):
    raise SystemExit("Expected one passing Android real-server sync case")
