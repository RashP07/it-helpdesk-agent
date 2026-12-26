"use client";

import { useEffect, useRef, useState } from "react";
import { MagnifyingGlassIcon } from "@phosphor-icons/react";
import { Combobox, MultiCombobox } from "@/components";
import { searchPeople, type PersonOption, type PersonSearch } from "./people/actions";

/** Options from the server as you type, a few at a time: a company can have thousands of people. */
function usePeople(filter: Omit<PersonSearch, "q">, first: PersonOption[]) {
  const [found, setFound] = useState<PersonOption[]>(first);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const search = (q: string, wait = 200) => {
    clearTimeout(timer.current);
    const mine = ++latest.current;
    timer.current = setTimeout(async () => {
      const people = await searchPeople({ q, ...filter });
      if (mine === latest.current) setFound(people); // a slower, older answer doesn't replace a newer one
    }, wait);
  };
  return { found, search };
}

/** The picked people stay in the list, or their names couldn't be shown. */
const keep = (picked: PersonOption[], found: PersonOption[]) => [...picked, ...found.filter((f) => !picked.some((p) => p.value === f.value))];

type Props = { label: string; hint?: string; placeholder?: string; approversOnly?: boolean; /** Also people who start later. */ coming?: boolean; departmentId?: string; exclude?: string[]; disabled?: boolean };

export function PersonPicker({ value, onChange, label, hint, placeholder = "Search by name or email", ...filter }: Props & { value: PersonOption | null; onChange: (p: PersonOption | null) => void }) {
  const { disabled, ...rest } = filter;
  const { found, search } = usePeople(rest, value ? [value] : []);
  const options = keep(value ? [value] : [], found);
  return (
    <Combobox
      label={label}
      hint={hint}
      placeholder={placeholder}
      lead={<MagnifyingGlassIcon />}
      emptyText="Nobody matches. Try their email."
      options={options}
      value={value?.value ?? null}
      onValueChange={(v) => onChange(options.find((o) => o.value === v) ?? null)}
      onSearch={search}
      onOpenChange={(open) => { if (open) search("", 0); }}
      disabled={disabled}
    />
  );
}

export function PeoplePicker({ value, onChange, label, hint, placeholder = "Search by name or email", ...filter }: Props & { value: PersonOption[]; onChange: (p: PersonOption[]) => void }) {
  const { disabled, ...rest } = filter;
  const { found, search } = usePeople(rest, value);
  const options = keep(value, found);
  return (
    <MultiCombobox
      label={label}
      hint={hint}
      placeholder={placeholder}
      emptyText="Nobody matches."
      options={options}
      value={value.map((v) => v.value)}
      onValueChange={(ids) => onChange(options.filter((o) => ids.includes(o.value)))}
      onSearch={search}
      onOpenChange={(open) => { if (open) search("", 0); }}
      disabled={disabled}
    />
  );
}
