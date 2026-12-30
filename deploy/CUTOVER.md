# Cut-over: flickrgroopy.net -> v2 on Lambda

State before the switch (all prepared, nothing public has changed):
- Stack `groopy-v2` (eu-west-2) is live at https://v2.flickrgroopy.net. CloudFront
  `E3RKYQQ2AS3I85` already also answers to `flickrgroopy.net` (cert covers both).
- The Route 53 zone `Z08892682RGXKO31X32IG` mirrors the Lightsail zone and has the
  apex A/AAAA staged as an alias to the v2 CloudFront distribution.
- The registrar still points at the Lightsail nameservers, so the world still sees
  the old server (35.176.90.156). The old site is "About"; the new one is "About v2".

## 1. Switch (one command; registrar nameservers -> Route 53)
    aws route53domains update-domain-nameservers --region us-east-1 \
      --domain-name flickrgroopy.net \
      --nameservers Name=ns-1355.awsdns-41.org Name=ns-1616.awsdns-10.co.uk \
                    Name=ns-610.awsdns-12.net  Name=ns-206.awsdns-25.com
Then at once, so sign-in returns to the apex (not to v2.):
    DOMAIN_NAME=flickrgroopy.net EXTRA_DOMAIN_NAME=v2.flickrgroopy.net ./deploy/deploy.sh

## 2. Watch it happen
Menu says "About v2" on the new site, "About" on the old one:
    curl -s https://flickrgroopy.net/ | grep -o "About v2\|>About<"
    dig +short NS flickrgroopy.net     # ns-1355... etc. once the registry has updated
Mixed answers for up to ~48h are normal (resolvers cache the old nameservers).

## 3. Rollback (fast, once Route 53 is authoritative)
Point the apex back at the old server (60s TTL):
    aws route53 change-resource-record-sets --hosted-zone-id Z08892682RGXKO31X32IG \
      --change-batch '{"Changes":[
       {"Action":"DELETE","ResourceRecordSet":{"Name":"flickrgroopy.net.","Type":"AAAA","AliasTarget":{"HostedZoneId":"Z2FDTNDATAQYW2","DNSName":"d3fqffvdmywyoo.cloudfront.net.","EvaluateTargetHealth":false}}},
       {"Action":"UPSERT","ResourceRecordSet":{"Name":"flickrgroopy.net.","Type":"A","TTL":60,"ResourceRecords":[{"Value":"35.176.90.156"}]}}]}'
Reverting the nameservers instead is slow (registry cache, up to 48h).

## 4. Later
Lightsail snapshot, stop then delete `groopy-nodejs`, release `groopy-staticip`,
revoke the old Flickr key (6d74...), tidy the Lightsail DNS zone.
