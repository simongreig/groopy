#!/usr/bin/env bash
# Deploy groopy v2 to AWS (Lambda + CloudFront).
#
# Usage: deploy/deploy.sh
#
# Settings come from deploy/.env.deploy (git-ignored, never committed):
#   CERTIFICATE_ARN     written by deploy/request-cert.sh
#   FLICKR_API_KEY      Flickr API key (the NEW key for this deployment)
#   FLICKR_API_SECRET   Flickr API secret
#   SESSION_SECRET      long random string (openssl rand -hex 32)
# Optional: DOMAIN_NAME, EXTRA_DOMAIN_NAME, STACK_NAME, AWS_REGION, GROOPY_MSG
# (GROOPY_MSG is the site banner, HTML allowed; keep double quotes and commas out of it.
#  Set GROOPY_MSG= to an empty value in the env file to switch the banner off.)
set -euo pipefail

cd "$(dirname "$0")/.."
ENV_FILE="deploy/.env.deploy"

if [ ! -f "$ENV_FILE" ]; then
  echo "Missing ${ENV_FILE}. Copy deploy/.env.deploy.example and fill it in." >&2
  exit 1
fi
set -a; . "./${ENV_FILE}"; set +a

: "${FLICKR_API_KEY:?Missing FLICKR_API_KEY in ${ENV_FILE}}"
: "${FLICKR_API_SECRET:?Missing FLICKR_API_SECRET in ${ENV_FILE}}"
: "${SESSION_SECRET:?Missing SESSION_SECRET in ${ENV_FILE}}"
: "${CERTIFICATE_ARN:?Missing CERTIFICATE_ARN - run deploy/request-cert.sh first}"

DOMAIN_NAME="${DOMAIN_NAME:-flickrgroopy.net}"
EXTRA_DOMAIN_NAME="${EXTRA_DOMAIN_NAME-v2.flickrgroopy.net}"
STACK_NAME="${STACK_NAME:-groopy-v2}"
AWS_REGION="${AWS_REGION:-eu-west-2}"
DEFAULT_MSG='2027 is Groopy'\''s 20th birthday! New version is being tested. Try it at <a href=https://new.flickrgroopy.net target=_blank rel=noopener>new.flickrgroopy.net</a>'
GROOPY_MSG="${GROOPY_MSG-$DEFAULT_MSG}"
export AWS_REGION AWS_DEFAULT_REGION="$AWS_REGION"

echo "==> Assembling Lambda package"
rm -rf .lambda
mkdir .lambda
cp -R app.js contexts.js bin public package.json package-lock.json .lambda/
cp deploy/run.sh .lambda/run.sh
chmod +x .lambda/run.sh
(cd .lambda && npm ci --omit=dev --ignore-scripts)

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
    ${EXTRA_DOMAIN_NAME:+"ExtraDomainName=${EXTRA_DOMAIN_NAME}"} \
    "GroopyMsg=\"${GROOPY_MSG}\""

CF_DOMAIN=$(aws cloudformation describe-stacks --stack-name "$STACK_NAME" \
  --query "Stacks[0].Outputs[?OutputKey=='DistributionDomainName'].OutputValue" --output text)

echo
echo "Deployed."
echo "  First deploy? Create this DNS record at your DNS provider:"
echo "    CNAME  ${DOMAIN_NAME}  ->  ${CF_DOMAIN}"
echo "  Then open https://${DOMAIN_NAME}"
