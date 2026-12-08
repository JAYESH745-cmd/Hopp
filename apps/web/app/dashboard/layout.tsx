import Link from "next/link";

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return <main className="dashboard"><div className="dashboard-grid"><aside className="side"><Link href="/dashboard">Overview</Link><Link href="/dashboard/conversations">Conversations</Link><Link href="/dashboard/settings">Settings</Link></aside><section>{children}</section></div></main>;
}
