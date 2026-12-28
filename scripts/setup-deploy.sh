#!/usr/bin/env bash
# Lets the main branch of the repository on GitHub deploy to Firebase. Run it
# once as an owner of the project. It can be repeated.
set -euo pipefail

PROJECT=signal-9546d
# ryohey/signal-backend. The number stays the same when the name changes, and
# nobody else can get it.
REPOSITORY_ID=1510798787
POOL=github
PROVIDER=signal-backend
ACCOUNT="github-deploy@$PROJECT.iam.gserviceaccount.com"

NUMBER=$(gcloud projects describe "$PROJECT" --format="value(projectNumber)")
POOL_NAME="projects/$NUMBER/locations/global/workloadIdentityPools/$POOL"

# Runs a command until it succeeds, because new accounts take a while to appear
retry() {
  for _ in 1 2 3 4 5; do
    "$@" >/dev/null && return
    sleep 5
  done
  echo "Failed: $*" >&2
  return 1
}

gcloud services enable iamcredentials.googleapis.com sts.googleapis.com \
  --project="$PROJECT"

gcloud iam service-accounts describe "$ACCOUNT" --project="$PROJECT" \
  >/dev/null 2>&1 ||
  gcloud iam service-accounts create github-deploy --project="$PROJECT" \
    --display-name="Deployment from GitHub"

for role in \
  roles/firebase.admin \
  roles/cloudfunctions.developer \
  roles/serviceusage.serviceUsageConsumer; do
  retry gcloud projects add-iam-policy-binding "$PROJECT" \
    --member="serviceAccount:$ACCOUNT" --role="$role" --condition=None
done

# The account that the functions run as, see functions/src/serviceAccount.ts
RUNTIME="functions-runtime@$PROJECT.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$RUNTIME" --project="$PROJECT" \
  >/dev/null 2>&1 ||
  gcloud iam service-accounts create functions-runtime --project="$PROJECT" \
    --display-name="Functions"
for role in roles/datastore.user roles/firebaseauth.admin; do
  retry gcloud projects add-iam-policy-binding "$PROJECT" \
    --member="serviceAccount:$RUNTIME" --role="$role" --condition=None
done
# It signs tokens only for itself, for the account for reviews
retry gcloud iam service-accounts add-iam-policy-binding "$RUNTIME" \
  --project="$PROJECT" --member="serviceAccount:$RUNTIME" \
  --role=roles/iam.serviceAccountTokenCreator

# The default accounts are for disableApp and for builds
for runtime in \
  "$RUNTIME" \
  "$PROJECT@appspot.gserviceaccount.com" \
  "$NUMBER-compute@developer.gserviceaccount.com"; do
  retry gcloud iam service-accounts add-iam-policy-binding "$runtime" \
    --project="$PROJECT" --member="serviceAccount:$ACCOUNT" \
    --role=roles/iam.serviceAccountUser
done

gcloud iam workload-identity-pools describe "$POOL" --project="$PROJECT" \
  --location=global >/dev/null 2>&1 ||
  gcloud iam workload-identity-pools create "$POOL" --project="$PROJECT" \
    --location=global --display-name="GitHub Actions"

gcloud iam workload-identity-pools providers describe "$PROVIDER" \
  --project="$PROJECT" --location=global \
  --workload-identity-pool="$POOL" >/dev/null 2>&1 ||
  gcloud iam workload-identity-pools providers create-oidc "$PROVIDER" \
    --project="$PROJECT" --location=global --workload-identity-pool="$POOL" \
    --issuer-uri="https://token.actions.githubusercontent.com" \
    --attribute-mapping="google.subject=assertion.sub,attribute.repository_id=assertion.repository_id" \
    --attribute-condition="assertion.repository_id == '$REPOSITORY_ID' && assertion.ref == 'refs/heads/main'"

retry gcloud iam service-accounts add-iam-policy-binding "$ACCOUNT" \
  --project="$PROJECT" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/$POOL_NAME/attribute.repository_id/$REPOSITORY_ID"

echo
echo "Save this as the variable GCP_WORKLOAD_IDENTITY_PROVIDER, at"
echo "https://github.com/ryohey/signal-backend/settings/variables/actions/new"
echo
echo "$POOL_NAME/providers/$PROVIDER"
