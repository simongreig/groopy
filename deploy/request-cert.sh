#!/usr/bin/env bash
# Request (or reuse) the ACM certificate CloudFront needs for the custom domain(s).
#
# CloudFront only accepts certificates from us-east-1, regardless of which
# region the rest of the stack lives in.
#
# Usage: deploy/request-cert.sh [domain] [extra-domain]
#        (defaults: v2.flickrgroopy.net, plus flickrgroopy.net for the cut-over)
#
# Prints the DNS CNAME record(s) to add at your DNS provider, waits for the
# certificate to be issued, then saves its ARN into deploy/.env.deploy.
set -euo pipefail

cd "$(dirname "$0")/.."
DOMAIN="${1:-v2.flickrgroopy.net}"
EXTRA="${2-flickrgroopy.net}"
ENV_FILE="deploy/.env.deploy"
CERT_REGION="us-east-1"

ARN=$(aws acm list-certificates --region "$CERT_REGION" \
  --query "CertificateSummaryList[?DomainName=='${DOMAIN}'] | [0].CertificateArn" \
  --output text)

if [ -z "$ARN" ] || [ "$ARN" = "None" ]; then
  echo "Requesting certificate for ${DOMAIN} ${EXTRA} in ${CERT_REGION}..."
  ARN=$(aws acm request-certificate --region "$CERT_REGION" \
    --domain-name "$DOMAIN" --validation-method DNS \
    ${EXTRA:+--subject-alternative-names "$EXTRA"} \
    --query CertificateArn --output text)
  sleep 8   # ACM needs a moment before validation details are available
else
  echo "Reusing existing certificate for ${DOMAIN}"
fi

echo "Certificate: ${ARN}"
echo
echo "Add these DNS records at your DNS provider (type CNAME):"
aws acm describe-certificate --region "$CERT_REGION" --certificate-arn "$ARN" \
  --query "Certificate.DomainValidationOptions[].ResourceRecord.[Name,Value]" \
  --output text | awk '{ print "  Name:  " $1 "\n  Value: " $2 "\n" }'
echo "Waiting for validation (Ctrl-C is safe; re-run this script to resume)..."
aws acm wait certificate-validated --region "$CERT_REGION" --certificate-arn "$ARN"

touch "$ENV_FILE"
grep -v '^CERTIFICATE_ARN=' "$ENV_FILE" > "${ENV_FILE}.tmp" || true
echo "CERTIFICATE_ARN=${ARN}" >> "${ENV_FILE}.tmp"
mv "${ENV_FILE}.tmp" "$ENV_FILE"
chmod 600 "$ENV_FILE"
echo "Certificate issued. Saved CERTIFICATE_ARN to ${ENV_FILE}."
