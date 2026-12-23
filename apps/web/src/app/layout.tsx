import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { AuthProvider } from "@/lib/auth";
import "./globals.css";

export const metadata: Metadata = { title: "Twiggy Genie: order food by just asking", description: "An AI food-ordering assistant that respects your diet, allergies and budget." };
export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#f97316" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="font-sans antialiased"><AuthProvider>{children}</AuthProvider></body>
    </html>
  );
}
