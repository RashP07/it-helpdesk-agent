import Link from "next/link";
import { CaretLeftIcon, CaretRightIcon } from "@phosphor-icons/react/dist/ssr";
import { LinkButton } from "@/components";

export const PAGE_SIZE = 50;

/** The page number from the address bar: anything odd means page 1. */
export function pageFrom(value: string | undefined) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n < 100_000 ? n : 1;
}

/** "51 to 100 of 2,340", with links to the pages before and after. */
export function Pager({ page, total, noun, href }: { page: number; total: number; noun: string; href: (page: number) => string }) {
  const first = Math.min((page - 1) * PAGE_SIZE + 1, total);
  const last = Math.min(page * PAGE_SIZE, total);
  const say = (n: number) => n.toLocaleString("en-IN");
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center justify-between gap-3">
      <p className="m-0 text-caption text-ink-3">{total > PAGE_SIZE ? `${say(first)} to ${say(last)} of ${say(total)} ${noun}` : `${say(total)} ${noun}`}</p>
      {total > PAGE_SIZE && (
        <div className="flex gap-2">
          {page > 1 && <LinkButton size="sm" icon={<CaretLeftIcon />} render={<Link href={href(page - 1)} />}>Previous</LinkButton>}
          {last < total && <LinkButton size="sm" trail={<CaretRightIcon />} render={<Link href={href(page + 1)} />}>Next</LinkButton>}
        </div>
      )}
    </nav>
  );
}
