#!/usr/bin/env bash
# Print the secret URL of the /ops admin page (429 counts).
# Run this yourself in a terminal; the URL contains the secret token.
set -euo pipefail
cd "$(dirname "$0")/.."
set -a; . ./deploy/.env.deploy; set +a
: "${ADMIN_TOKEN:?No ADMIN_TOKEN yet - run deploy/deploy.sh once}"
echo "https://${DOMAIN_NAME:-new.flickrgroopy.net}/ops/${ADMIN_TOKEN}"
