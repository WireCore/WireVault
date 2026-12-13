#!/bin/sh
# The "browser" of the desktop E2E ($BROWSER for xdg-open): writes down the
# URL the app opens; the test reads it and drives the page itself.
echo "$1" >>/tmp/wirevault-e2e-urls
