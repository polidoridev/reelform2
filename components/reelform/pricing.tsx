import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import Brand from "./brand";
import "./accounts.css";

export default function Pricing() {
  return (
    <div className="account-shell">
      <header className="account-header">
        <Brand />
        <nav>
          <Link prefetch={false} href="/studio" className="quick-access-tab">TransferLab</Link>
          <Link prefetch={false} href="/cinemalab">CinemaLab</Link>
          <Link prefetch={false} href="/account" className="account-nav-button">
            My account <ArrowUpRight size={15} />
          </Link>
        </nav>
      </header>
      <main className="pricing-page">
        <div className="pricing-intro">
          <h1>Reelform is closing</h1>
          <p>Subscriptions, credit purchases and automatic refills are closed. Current subscriptions end December 31, 2026 at midnight Toronto time, as January 1 begins.</p>
          <Link href="/account?tab=billing" className="account-secondary">View your billing history</Link>
        </div>
      </main>
    </div>
  );
}
