// User profile exposed by login, email verification, and session-check responses.
export interface AuthUser {
  id: string;
  email: string;
  username: string | null;
  role: string | null;
  emailVerified: boolean;
}

export function canModerateImages(role: string | null | undefined): boolean {
  return role === "admin" || role === "image_moderator";
}
