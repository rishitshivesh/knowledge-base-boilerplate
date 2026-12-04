#!/usr/bin/env python3
"""Validate shared record structure; not a DLP or authorization checker."""
import json
import sys
from pathlib import Path
try:
    from jsonschema import Draft202012Validator, FormatChecker
except ImportError:
    sys.exit('Install requirements.txt in an approved Python environment.')
root = Path(__file__).resolve().parents[1]
schema = json.loads((root/'schemas/record.schema.json').read_text())
validator = Draft202012Validator(schema, format_checker=FormatChecker())
records, errors = {}, []
folders = {'entities':'entity','evidence':'evidence','activity':'activity','insights':'insight'}
for path in sorted((root/'data').rglob('*.json')):
    try:
        record = json.loads(path.read_text())
        issues = list(validator.iter_errors(record))
        if issues:
            errors.extend(f'{path.name}: {e.message}' for e in issues); continue
        rid = record['id']
        if rid in records: errors.append(f'Duplicate ID: {rid}')
        if path.stem != rid: errors.append(f'Filename mismatch: {path.name}')
        if folders.get(path.parent.name) != record['kind'] or not rid.startswith(record['kind']+'-'):
            errors.append(f'Kind mismatch: {path.name}')
        records[rid] = record
    except (ValueError, OSError) as exc:
        errors.append(f'{path.name}: {exc}')
for rid, record in records.items():
    for rel in record['relations']:
        if rel['target_id'] not in records: errors.append(f'{rid}: unresolved reference {rel["target_id"]}')
    if record['kind']=='insight' and not any(records.get(r['target_id'],{}).get('kind')=='evidence' for r in record['relations']):
        errors.append(f'{rid}: insight requires evidence relation')
if errors:
    print('\n'.join(errors)); sys.exit(1)
print(f'Validated {len(records)} records. Manual classification, consent and destination review still required.')
