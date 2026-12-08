import type { Metadata } from "next";
import Link from "next/link";
import "./globals.css";
import { Providers } from "./providers";
import { AccountLink, DashboardLink } from "../components/account-link";

export const metadata: Metadata = { title: "Hopp", description: "Local-first memory across AI conversations" };

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body><Providers><div className="app-shell"><nav className="nav"><Link className="brand" href="/">Hopp<span className="brand-dot">.</span></Link><div className="nav-links"><DashboardLink /><Link href="/privacy">Privacy</Link></div><AccountLink /></nav>{children}</div></Providers></body></html>;
}
