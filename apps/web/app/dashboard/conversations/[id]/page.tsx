import { DashboardClient } from "../../../../components/dashboard-client";
export default async function ConversationPage({ params }: { params: Promise<{ id: string }> }) { const { id } = await params; return <DashboardClient view="detail" conversationId={id} />; }
