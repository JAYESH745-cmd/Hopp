import { WebsiteSignIn } from "../../../components/website-sign-in";

export default function SignInPage() {
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY) return <main className="container"><section className="hero"><p className="eyebrow">OPTIONAL CLOUD SYNC</p><h1>Authentication is not configured.</h1><p className="lead">Local context transfer works without an account. Add the Clerk variables in <code>.env.local</code> to activate sign-in and authenticated Convex synchronization.</p></section></main>;
  return <main className="auth-page"><WebsiteSignIn /></main>;
}
