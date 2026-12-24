import { createAuthClient } from "better-auth/react";
import { phoneNumberClient } from "better-auth/client/plugins";

/** The browser side of sign-in. Same origin, so no URL is needed. */
export const authClient = createAuthClient({
  plugins: [phoneNumberClient()],
});

export const { useSession, signOut } = authClient;
