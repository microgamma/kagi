#!/usr/bin/env bash
# Uploads a web build to the bucket of CloudFormation stack $1 and refreshes
# CloudFront. Usage: scripts/publish-web.sh <stack> <dist-dir>
#
# Vite names every script, stylesheet, font and the WebAssembly core by its
# hash, under assets/: those are cached for a year. Everything else
# (index.html, sw.js, the manifest, the icon) is revalidated on every load,
# so the service worker sees a release at once.
set -euo pipefail
stack=${1:?usage: publish-web.sh <stack> <dist-dir>}
dist=${2:?usage: publish-web.sh <stack> <dist-dir>}

output() {
  aws cloudformation describe-stacks --stack-name "$stack" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text
}
bucket=$(output BucketName)
distribution=$(output DistributionId)

immutable='public,max-age=31536000,immutable'
# First what index.html points at: the hashed files, WebAssembly with its type.
aws s3 sync "$dist/assets" "s3://$bucket/assets" --only-show-errors \
  --exclude '*.wasm' --cache-control "$immutable"
aws s3 cp "$dist/assets" "s3://$bucket/assets" --recursive --only-show-errors \
  --exclude '*' --include '*.wasm' --content-type application/wasm --cache-control "$immutable"
# Then the rest.
aws s3 sync "$dist" "s3://$bucket" --delete --only-show-errors \
  --exclude 'assets/*' --cache-control 'public,max-age=0,must-revalidate'
# Last, the previous release's hashed files (everything is uploaded by now,
# so this only deletes).
aws s3 sync "$dist/assets" "s3://$bucket/assets" --delete --only-show-errors

aws cloudfront create-invalidation --distribution-id "$distribution" --paths '/*' \
  --query 'Invalidation.Id' --output text >/dev/null
echo "published to $(output Url)"
