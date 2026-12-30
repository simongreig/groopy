#!/usr/bin/env bash
# Build and deploy groopy v3 to AWS (Lambda + S3 + CloudFront).
#
# Usage: deploy/deploy.sh
#
# Settings come from deploy/.env.deploy (git-ignored, never committed):
#   CERTIFICATE_ARN     written by deploy/request-cert.sh
#   FLICKR_API_KEY      Flickr API key
#   FLICKR_API_SECRET   Flickr API secret
#   SESSION_SECRET      long random string that signs the session cookie
# Optional: DOMAIN_NAME, STACK_NAME, AWS_REGION, PREVIOUS_SESSION_SECRET
#
# If the file doesn't exist yet it is created for you: the Flickr key/secret
# are copied from .env and a fresh SESSION_SECRET is generated.
set -euo pipefail

cd "$(dirname "$0")/.."
ENV_FILE="deploy/.env.deploy"

# ── First run: seed the deploy env file from the local .env ──────────────────
if [ ! -f "$ENV_FILE" ]; then
  if [ ! -f .env ]; then
    echo "No ${ENV_FILE} and no .env to seed it from. See deploy/.env.deploy.example." >&2
    exit 1
  fi
  echo "Creating ${ENV_FILE} from .env (Flickr key/secret) + a new session secret"
  {
    grep -E '^(FLICKR_API_KEY|FLICKR_API_SECRET)=' .env
    echo "SESSION_SECRET=$(openssl rand -hex 32)"
  } > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
fi

# Secret path for the unlinked /ops admin page: generate once, keep forever.
# (Never printed here - run deploy/ops-url.sh to see the URL.)
if ! grep -q '^ADMIN_TOKEN=' "$ENV_FILE"; then
  echo "ADMIN_TOKEN=$(openssl rand -hex 24)" >> "$ENV_FILE"
fi

set -a; . "./${ENV_FILE}"; set +a

: "${FLICKR_API_KEY:?Missing FLICKR_API_KEY in ${ENV_FILE}}"
: "${FLICKR_API_SECRET:?Missing FLICKR_API_SECRET in ${ENV_FILE}}"
: "${SESSION_SECRET:?Missing SESSION_SECRET in ${ENV_FILE}}"
: "${CERTIFICATE_ARN:?Missing CERTIFICATE_ARN - run deploy/request-cert.sh first}"

DOMAIN_NAME="${DOMAIN_NAME:-new.flickrgroopy.net}"
STACK_NAME="${STACK_NAME:-groopy-v3}"
AWS_REGION="${AWS_REGION:-eu-west-2}"
export AWS_REGION AWS_DEFAULT_REGION="$AWS_REGION"

# ── 1. Build the React client ────────────────────────────────────────────────
echo "==> Building client"
npm ci
npm run build

# ── 2. Assemble the Lambda package (server code + production deps only) ──────
echo "==> Assembling Lambda package"
rm -rf .lambda
mkdir .lambda
cp -R server package.json package-lock.json .lambda/
rm -f .lambda/server/dev.js          # dev-only (needs Vite)
cp deploy/run.sh .lambda/run.sh
chmod +x .lambda/run.sh
(cd .lambda && npm ci --omit=dev --ignore-scripts)

# ── 3. Deploy the stack ──────────────────────────────────────────────────────
echo "==> Deploying stack ${STACK_NAME} to ${AWS_REGION}"
sam deploy \
  --template-file deploy/template.yaml \
  --stack-name "$STACK_NAME" \
  --region "$AWS_REGION" \
  --resolve-s3 \
  --capabilities CAPABILITY_IAM \
  --no-confirm-changeset \
  --no-fail-on-empty-changeset \
  --parameter-overrides \
    "DomainName=${DOMAIN_NAME}" \
    "CertificateArn=${CERTIFICATE_ARN}" \
    "FlickrApiKey=${FLICKR_API_KEY}" \
    "FlickrApiSecret=${FLICKR_API_SECRET}" \
    "SessionSecret=${SESSION_SECRET}" \
    "AdminToken=${ADMIN_TOKEN}" \
    ${PREVIOUS_SESSION_SECRET:+"PreviousSessionSecret=${PREVIOUS_SESSION_SECRET}"}

output() {
  aws cloudformation describe-stacks --stack-name "$STACK_NAME" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}
BUCKET=$(output SiteBucketName)
DIST_ID=$(output DistributionId)
CF_DOMAIN=$(output DistributionDomainName)

# ── 4. Upload the static site ────────────────────────────────────────────────
echo "==> Uploading static site to s3://${BUCKET}"
# Hashed assets never change, so they can be cached forever
aws s3 sync dist/assets "s3://${BUCKET}/assets" --delete \
  --cache-control "public,max-age=31536000,immutable"
# Everything else (index.html, images) must revalidate so deploys show up
aws s3 sync dist "s3://${BUCKET}" --delete --exclude "assets/*" \
  --cache-control "no-cache"

aws cloudfront create-invalidation --distribution-id "$DIST_ID" \
  --paths "/index.html" "/favicon.png" "/groopy.png" "/spinner.gif" >/dev/null

echo
echo "Deployed."
echo "  If this is the first deploy, create this DNS record at your DNS provider:"
echo "    CNAME  ${DOMAIN_NAME}  ->  ${CF_DOMAIN}"
echo "  Then open https://${DOMAIN_NAME}"
