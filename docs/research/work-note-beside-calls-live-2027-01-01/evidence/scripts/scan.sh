#!/bin/sh
# Examines each text file of the evidence for a home path, an e-mail address, and a key. It prints only file names.
# Usage: scan.sh <directory>. Exit 1 when a file has one.
set -u
found=0
for pattern in '/Users/' '/home/' '[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}' '(ark|sk)-[A-Za-z0-9_-]{12,}' 'Bearer [A-Za-z0-9._-]{8,}' 'API_KEY=[^$" ]'; do
  files=$(grep -rIlE -- "$pattern" "$1" | grep -v '/scan\.sh$')
  if [ -n "$files" ]; then echo "found [$pattern] in:"; echo "$files"; found=1; fi
done
[ "$found" = 0 ] && echo "scan: no home path, no e-mail address, no key"
exit $found
