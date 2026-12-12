"""Both hosted and local PostgreSQL acceptance must execute without skips."""
import sys
import xml.etree.ElementTree as ET

report = ET.parse(sys.argv[1])
if not report.findall(".//testcase") or any(report.findall(".//" + tag) for tag in ("skipped", "failure", "error")):
    sys.exit("PostgreSQL acceptance must pass without skips")
