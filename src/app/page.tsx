import { redirect } from "next/navigation";

// The proxy sends "/" to /chat or /login; this is the fallback.
export default function Home() {
  redirect("/chat");
}
