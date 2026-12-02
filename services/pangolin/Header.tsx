"use client";

import type { ReactNode } from "react";
import { useEffect } from "react";
import Link from "next/link";
import { mark } from "./mark";
import { applyTheme } from "./theme";

export function GateTheme() {
    useEffect(() => applyTheme(mark), []);
    return null;
}

export function GateHeader({ children }: { children?: ReactNode }) {
    return (
        <header className="site gate-header">
            <span className="site-logo" aria-hidden="true" dangerouslySetInnerHTML={{ __html: mark }} />
            <Link href="/">gate</Link>
            {children}
        </header>
    );
}
