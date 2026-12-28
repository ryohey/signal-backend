/**
 * The account that the functions run as. It may only use Firestore and
 * Firebase Auth, unlike the default accounts, which may change almost
 * everything in the project. scripts/setup-deploy.sh makes it.
 */
export const SERVICE_ACCOUNT = "functions-runtime@"
