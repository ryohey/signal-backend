#!/usr/bin/env bash
# Makes a new password for the account that the stores of ChatGPT and Claude
# review the app with, and prints it. Run it as an owner of the project. The
# password before stops working.
set -euo pipefail

PROJECT=signal-9546d
NUMBER=$(gcloud projects describe "$PROJECT" --format="value(projectNumber)")
# The account that the function `api` runs as. It may sign tokens only for
# itself, with which the reviewer signs in.
RUNTIME="$NUMBER-compute@developer.gserviceaccount.com"

gcloud services enable iamcredentials.googleapis.com --project="$PROJECT"
gcloud iam service-accounts add-iam-policy-binding "$RUNTIME" \
  --project="$PROJECT" --member="serviceAccount:$RUNTIME" \
  --role=roles/iam.serviceAccountTokenCreator >/dev/null

PASSWORD=$(openssl rand -hex 24)
HASH=$(printf %s "$PASSWORD" | sha256sum | cut -d " " -f 1)

# Only the hash is stored
curl --fail --silent --show-error --output /dev/null --request PATCH \
  "https://firestore.googleapis.com/v1/projects/$PROJECT/databases/(default)/documents/settings/review" \
  --header "Authorization: Bearer $(gcloud auth print-access-token)" \
  --header "Content-Type: application/json" \
  --data "{\"fields\":{\"passwordHash\":{\"stringValue\":\"$HASH\"}}}"

echo
echo "The password for the review. It is not shown again:"
echo
echo "$PASSWORD"
