"use server";

import { refresh } from "next/cache";
import { dir, hasLocale, type Locale } from "@/i18n/config";
import { getDictionary } from "@/i18n/dictionaries";
import { sendMail, welcomeMail, type MailResult } from "@/lib/mail";
import { siteOrigin } from "@/lib/site";
import { createServiceClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { isValidEmail, normalizeEmail } from "@/lib/validation";

export type AddReaderState = {
  status: "idle" | "linked" | "invited" | "testInvited" | "error";
  error?: "invalidEmail" | "noBook" | "generic";
  /** Whether the welcome email went out (or email is not set up). */
  mail?: MailResult;
};

export type ResendState = { status: "idle" | MailResult | "error" };

/** The welcome email, in the language the owner is using the panel in. Never throws. */
async function sendWelcome(email: string, name: string | null, lang: Locale, testOnly = false): Promise<MailResult> {
  try {
    return await composeAndSend(email, name, lang, testOnly);
  } catch {
    return "failed";
  }
}

async function composeAndSend(email: string, name: string | null, lang: Locale, testOnly: boolean): Promise<MailResult> {
  const dict = await getDictionary(lang);
  return sendMail(
    welcomeMail({
      to: email,
      name,
      // An invite for the type test alone points at the test; it asks for the sign-in first.
      loginUrl: `${await siteOrigin()}/${lang}/${testOnly ? "test" : "login"}`,
      appName: dict.app.name,
      dir: dir(lang),
      text: testOnly ? dict.email.testInvite : dict.email.welcome,
    }),
  );
}

const localeOf = (formData: FormData): Locale => {
  const lang = String(formData.get("lang") ?? "");
  return hasLocale(lang) ? lang : "ar";
};

// Every function below is also checked by the database (assert_admin), so a
// non-owner calling these actions directly gets nothing.
async function ownerClient() {
  const supabase = await createClient();
  const { data: isAdmin } = await supabase.rpc("is_admin");
  return isAdmin === true ? supabase : null;
}

export async function addReader(_previous: AddReaderState, formData: FormData): Promise<AddReaderState> {
  const supabase = await ownerClient();
  if (!supabase) return { status: "error", error: "generic" };

  const email = normalizeEmail(formData.get("email"));
  const name = String(formData.get("name") ?? "").trim().slice(0, 120);
  const book = String(formData.get("book") ?? "");
  if (!isValidEmail(email)) return { status: "error", error: "invalidEmail" };
  if (!book) return { status: "error", error: "noBook" };
  if (book === TEST_ONLY) return inviteForTest(email, name, localeOf(formData));

  const { data, error } = await supabase.rpc("admin_add_reader", {
    p_email: email,
    p_display_name: name,
    p_book_slug: book,
  });
  if (error) return { status: "error", error: "generic" };

  refresh();
  if (data === "linked") return { status: "linked" };
  // A new invitation: tell them the book is there and how to sign in. Someone
  // who already has an account just finds the book in their library.
  const mail = await sendWelcome(email, name || null, localeOf(formData));
  return { status: "invited", mail };
}

/** The book choice that invites someone to the type test alone, with no book. */
const TEST_ONLY = "test-only";

/**
 * Lets an email sign in with no book, so its owner can take the type test
 * (the test needs a signed-in account and nothing else). Called only after
 * ownerClient() confirmed the owner; the invites table is closed to everyone
 * else, so the write goes through the service key.
 */
async function inviteForTest(email: string, name: string, lang: Locale): Promise<AddReaderState> {
  const service = createServiceClient();
  if (!service) return { status: "error", error: "generic" };
  const row = { email, display_name: name || null };
  // A name given replaces the old one; no name keeps whatever the invite had.
  const { error } = name
    ? await service.from("invites").upsert(row, { onConflict: "email" })
    : await service.from("invites").upsert(row, { onConflict: "email", ignoreDuplicates: true });
  if (error) return { status: "error", error: "generic" };
  refresh();
  return { status: "testInvited", mail: await sendWelcome(email, name || null, lang, true) };
}

/** Sends the welcome again to a reader or an invited email. Owner only. */
export async function resendWelcome(_previous: ResendState, formData: FormData): Promise<ResendState> {
  const supabase = await ownerClient();
  if (!supabase) return { status: "error" };
  const email = normalizeEmail(formData.get("email"));
  if (!isValidEmail(email)) return { status: "error" };
  const name = String(formData.get("name") ?? "").trim().slice(0, 120) || null;
  return { status: await sendWelcome(email, name, localeOf(formData)) };
}

export async function setReaderActive(readerId: string, active: boolean) {
  const supabase = await ownerClient();
  if (!supabase) return;
  await supabase.rpc("admin_set_reader_active", { p_reader_id: readerId, p_active: active });
  refresh();
}

export async function setEntitlement(readerId: string, bookSlug: string, active: boolean) {
  const supabase = await ownerClient();
  if (!supabase) return;
  await supabase.rpc("admin_set_entitlement", {
    p_reader_id: readerId,
    p_book_slug: bookSlug,
    p_active: active,
  });
  refresh();
}

export async function setSallaProduct(formData: FormData) {
  const supabase = await ownerClient();
  if (!supabase) return;
  const sku = String(formData.get("sku") ?? "").trim().slice(0, 120);
  const book = String(formData.get("book") ?? "");
  if (!sku || !book) return;
  await supabase.rpc("admin_set_salla_product", { p_sku: sku, p_book_slug: book });
  refresh();
}

export async function revokeDevice(readerId: string, deviceId: string) {
  const supabase = await ownerClient();
  if (!supabase) return;
  await supabase.rpc("admin_revoke_device", { p_reader_id: readerId, p_device_id: deviceId });
  refresh();
}

/** One chapter of a book as one reader gets it: hidden, or with its own text. */
export type ReaderChapter = {
  position: number;
  title: string;
  hidden: boolean;
  body_override: string | null;
  note: string | null;
};

export type OverrideState = {
  status: "idle" | "saved" | "error";
  /** Why the database refused it: the first chapter must stay, with the support line first. */
  error?: "supportLine" | "firstChapter";
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Well above any chapter in the book; keeps a pasted mistake from filling the database. */
const MAX_OVERRIDE = 400_000;

/** The book's chapters for one reader, for the owner to customise. Null if it cannot be read. */
export async function readerChapters(readerId: string, bookSlug: string): Promise<ReaderChapter[] | null> {
  const supabase = await ownerClient();
  if (!supabase || !UUID.test(readerId)) return null;
  const { data, error } = await supabase.rpc("admin_reader_chapters", {
    p_reader_id: readerId,
    p_book_slug: bookSlug,
  });
  return error ? null : (data as ReaderChapter[]);
}

/** Shows or hides one chapter for one reader, and sets or clears its own text. */
export async function setChapterOverride(_previous: OverrideState, formData: FormData): Promise<OverrideState> {
  const supabase = await ownerClient();
  if (!supabase) return { status: "error" };

  const readerId = String(formData.get("reader") ?? "");
  const bookSlug = String(formData.get("book") ?? "");
  const position = Number(formData.get("position"));
  // Browsers send a textarea's lines with \r\n; the book and the support-line check use \n.
  const body = String(formData.get("body") ?? "").replace(/\r\n?/g, "\n");
  const note = String(formData.get("note") ?? "").trim().slice(0, 500);
  if (!UUID.test(readerId) || !bookSlug || !Number.isInteger(position) || position < 1) return { status: "error" };
  if (body.length > MAX_OVERRIDE) return { status: "error" };

  const { error } = await supabase.rpc("admin_set_chapter_override", {
    p_reader_id: readerId,
    p_book_slug: bookSlug,
    p_position: position,
    p_hidden: formData.get("shown") !== "on",
    p_body_override: body.trim() ? body : null,
    p_note: note || null,
  });
  if (error) {
    if (error.message.includes("support_line")) return { status: "error", error: "supportLine" };
    if (error.message.includes("first_chapter_stays")) return { status: "error", error: "firstChapter" };
    return { status: "error" };
  }
  refresh();
  return { status: "saved" };
}
