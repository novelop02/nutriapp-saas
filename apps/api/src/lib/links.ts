import { env } from "../config/env.js";

// The token goes in the fragment: browsers never send it to any server
export function frontendLink(path: string, token: string): string {
  const url = new URL(path, env.APP_URL);
  url.hash = `token=${token}`;
  return url.toString();
}
