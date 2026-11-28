"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "next-auth/react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { PriceInsight } from "@/components/price-insight";
import { ImageUploader } from "@/components/image-uploader";
import {
  listingInputSchema, listingFaqDraftsSchema, AIRBNB_URL_MAX, MAPS_URL_MAX, PROPERTY_ID_MAX,
  MAX_LISTING_FAQS, FAQ_QUESTION_MAX, FAQ_ANSWER_MAX, type ListingFaq,
} from "@/lib/validation";
import { cn } from "@/lib/utils";
import { computeStayPricing, getMonthlyStayOffer, formatINR } from "@/lib/pricing";

const ROOM_TYPES = [
  { value: "ENTIRE", label: "Entire place", hint: "Guests have the whole place to themselves" },
  { value: "PRIVATE", label: "Private room", hint: "A private room in a shared space" },
  { value: "SHARED", label: "Shared room", hint: "A shared sleeping space" },
] as const;

const CHECK_IN_TIMES = [
  "Flexible",
  "11:00 AM",
  "12:00 PM",
  "1:00 PM",
  "2:00 PM",
  "3:00 PM",
  "4:00 PM",
  "5:00 PM",
  "6:00 PM",
  "After 6:00 PM",
];
const CHECK_OUT_TIMES = ["9:00 AM", "10:00 AM", "11:00 AM", "12:00 PM", "Flexible"];

type Amenity = { key: string; label: string };
type Policy = { policy: string; title: string; description: string };

export interface ListingFormInitial {
  title: string;
  description: string;
  faqs?: ListingFaq[];
  hostDisplayName: string;
  propertyType: string;
  roomType: string;
  addressLine: string;
  city: string;
  country: string;
  flatNumber: string;
  block: string;
  refCode?: string;
  mapsUrl?: string;
  airbnbUrl?: string;
  guestFavorite?: boolean;
  bedrooms: number;
  bathrooms: number;
  beds: number;
  maxGuests: number;
  maxInfants?: number;
  basePriceRupees: number;
  discountedPriceRupees?: number;
  monthlyPriceRupees?: number;
  minimumNights?: number;
  monthlyStayDiscountRupees?: number;
  cancellationPolicy: string;
  checkInTime?: string;
  checkOutTime?: string;
  houseRules?: string;
  wifiName?: string;
  wifiPassword?: string;
  amenityKeys: string[];
  imageUrls: string[];
}

export function ListingForm({
  amenities,
  blocks,
  policies,
  suggestedMinPaise,
  suggestedMaxPaise,
  platformFeePercent,
  initial,
  listingId,
}: {
  amenities: Amenity[];
  blocks: string[];
  policies: Policy[];
  suggestedMinPaise: number;
  suggestedMaxPaise: number;
  platformFeePercent: number;
  initial?: ListingFormInitial;
  listingId?: string;
}) {
  const router = useRouter();
  const { data: session, update } = useSession();
  const isEdit = !!listingId;
  const isAdmin = !!session?.user?.isAdmin;
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const makeInitialForm = () => ({
    title: initial?.title ?? "",
    description: initial?.description ?? "",
    hostDisplayName: initial?.hostDisplayName ?? "",
    propertyType: initial?.propertyType ?? "APARTMENT",
    roomType: initial?.roomType ?? "ENTIRE",
    // Location section is hidden for now (single society) — defaults keep the
    // record valid; existing listings keep their saved values when editing.
    addressLine: initial?.addressLine ?? "StayWithMe Society",
    city: initial?.city ?? "Bengaluru",
    country: initial?.country ?? "India",
    flatNumber: initial?.flatNumber ?? "",
    block: initial?.block ?? "",
    refCode: initial?.refCode ?? "",
    mapsUrl: initial?.mapsUrl ?? "",
    airbnbUrl: initial?.airbnbUrl ?? "",
    guestFavorite: initial?.guestFavorite ?? false,
    bedrooms: initial?.bedrooms ?? 1,
    bathrooms: initial?.bathrooms ?? 1,
    beds: initial?.beds ?? 1,
    maxGuests: initial?.maxGuests ?? 2,
    maxInfants: initial?.maxInfants ?? 0,
    basePriceRupees: initial?.basePriceRupees ?? 0,
    discountedPriceRupees: initial?.discountedPriceRupees ?? 0,
    monthlyPriceRupees: initial?.monthlyPriceRupees ?? 0,
    minimumNights: initial?.minimumNights ?? 0,
    monthlyStayDiscountRupees: initial?.monthlyStayDiscountRupees ?? 0,
    cancellationPolicy: initial?.cancellationPolicy ?? policies[0]?.policy ?? "FLEXIBLE",
    checkInTime: initial?.checkInTime ?? "",
    checkOutTime: initial?.checkOutTime ?? "",
    houseRules: initial?.houseRules ?? "",
    wifiName: initial?.wifiName ?? "",
    wifiPassword: initial?.wifiPassword ?? "",
  });
  const [form, setForm] = useState(makeInitialForm);
  const [amenityKeys, setAmenityKeys] = useState<string[]>(initial?.amenityKeys ?? []);
  const [imageUrls, setImageUrls] = useState<string[]>(initial?.imageUrls ?? []);
  const [faqs, setFaqs] = useState<ListingFaq[]>(initial?.faqs ?? []);

  // --- Draft auto-save (new listings only) -----------------------------------
  // Persist the in-progress "create listing" form to localStorage so a reload,
  // accidental back-navigation, or closed tab doesn't lose the host's work. An
  // existing listing (edit mode) is never drafted — it already has a saved row.
  const DRAFT_KEY = "swm:listing-draft:v1";
  const [draftRestored, setDraftRestored] = useState(false);
  const hydratedRef = useRef(false);

  // Restore a saved draft once, on mount.
  useEffect(() => {
    if (isEdit) return;
    try {
      const raw = localStorage.getItem(DRAFT_KEY);
      if (raw) {
        const d = JSON.parse(raw);
        if (d?.form) setForm((f) => ({ ...f, ...d.form }));
        if (Array.isArray(d?.amenityKeys)) setAmenityKeys(d.amenityKeys);
        if (Array.isArray(d?.imageUrls)) setImageUrls(d.imageUrls);
        const faqDraft = listingFaqDraftsSchema.safeParse(d?.faqs ?? []);
        if (faqDraft.success) setFaqs(faqDraft.data);
        else setError("The saved FAQ draft could not be restored. Please add those questions again.");
        const meaningful =
          (d?.form && (d.form.title || d.form.description || d.form.flatNumber)) ||
          (Array.isArray(d?.imageUrls) && d.imageUrls.length > 0) ||
          (faqDraft.success && faqDraft.data.some((faq) => faq.question || faq.answer));
        if (meaningful) setDraftRestored(true);
      }
    } catch {
      // ignore a corrupt draft
    }
    hydratedRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Save on every change, but only after the initial restore has run (so we
  // never overwrite a saved draft with the empty defaults on first paint).
  useEffect(() => {
    if (isEdit || !hydratedRef.current) return;
    try {
      localStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({ form, amenityKeys, imageUrls, faqs, savedAt: Date.now() })
      );
    } catch {
      // ignore storage quota / private-mode errors
    }
  }, [isEdit, form, amenityKeys, imageUrls, faqs]);

  function clearDraft() {
    try {
      localStorage.removeItem(DRAFT_KEY);
    } catch {
      // ignore
    }
  }

  function discardDraft() {
    clearDraft();
    setForm(makeInitialForm());
    setAmenityKeys([]);
    setImageUrls([]);
    setFaqs([]);
    setDraftRestored(false);
  }

  function set<K extends keyof typeof form>(key: K, val: (typeof form)[K]) {
    setForm((f) => ({ ...f, [key]: val }));
  }

  // Live echo of what a guest will see, so the host can't mis-set the sale price
  // without noticing (e.g. a "discount" that is actually higher than the base).
  const discountPreview = (() => {
    const base = form.basePriceRupees;
    const sale = form.discountedPriceRupees;
    if (!sale) return null;
    if (!base || sale >= base)
      return { text: "Must be lower than the base price.", error: true };
    const off = Math.round(((base - sale) / base) * 100);
    return {
      text: `Guests pay ₹${sale.toLocaleString("en-IN")} instead of ₹${base.toLocaleString(
        "en-IN"
      )} — ${off}% off.`,
      error: false,
    };
  })();

  const monthlyPreview = Number.isSafeInteger(form.monthlyPriceRupees) &&
    form.monthlyPriceRupees > 0 && form.basePriceRupees > 0 && !form.monthlyStayDiscountRupees
    ? getMonthlyStayOffer(
        { basePrice: form.basePriceRupees * 100, monthlyPrice: form.monthlyPriceRupees * 100 },
        { platformFeePercent }
      )
    : null;
  const exampleNights = Math.max(44, form.minimumNights || 0);
  const longerStayPreview = monthlyPreview
    ? computeStayPricing(
        { basePrice: form.basePriceRupees * 100, monthlyPrice: form.monthlyPriceRupees * 100 },
        exampleNights,
        { platformFeePercent }
      )
    : null;

  function toggleAmenity(key: string) {
    setAmenityKeys((keys) =>
      keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key]
    );
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");

    const payload = { ...form, amenityKeys, imageUrls, faqs };
    const parsed = listingInputSchema.safeParse(payload);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Please check the form.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(
        isEdit ? `/api/listings/${listingId}` : "/api/listings",
        {
          method: isEdit ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(parsed.data),
        }
      );

      if (!res.ok) {
        setSubmitting(false);
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? "Could not save listing.");
        return;
      }

      // Saved — go back to the dashboard the editor was opened from. Admins
      // moderating a listing return to the admin list; hosts go to their own.
      // Refresh the session in the background (so the navbar picks up the new
      // HOST role) instead of blocking the redirect on it.
      clearDraft();
      void update();
      router.push(session?.user?.isAdmin ? "/admin/listings" : "/host");
      router.refresh();
    } catch {
      setSubmitting(false);
      setError("Something went wrong. Check your connection and try again.");
    }
  }

  // Airbnb-style counter row (− value +), with hard min/max bounds.
  const counter = (
    key: "bedrooms" | "bathrooms" | "beds" | "maxGuests" | "maxInfants",
    label: string,
    min: number,
    max: number
  ) => (
    <div className="flex items-center justify-between px-4 py-3">
      <span className="text-sm font-medium">{label}</span>
      <div className="flex items-center gap-3">
        <button
          type="button"
          aria-label={`Fewer ${label.toLowerCase()}`}
          disabled={form[key] <= min}
          onClick={() => set(key, form[key] - 1)}
          className="grid h-8 w-8 place-items-center rounded-full border text-lg leading-none disabled:opacity-40"
        >
          −
        </button>
        <span className="w-6 text-center text-sm tabular-nums">{form[key]}</span>
        <button
          type="button"
          aria-label={`More ${label.toLowerCase()}`}
          disabled={form[key] >= max}
          onClick={() => set(key, form[key] + 1)}
          className="grid h-8 w-8 place-items-center rounded-full border text-lg leading-none disabled:opacity-40"
        >
          +
        </button>
      </div>
    </div>
  );

  return (
    <form onSubmit={onSubmit} className="space-y-8">
      {draftRestored && (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-800">
          <span>We restored your unsaved draft, so you can pick up where you left off.</span>
          <button
            type="button"
            onClick={discardDraft}
            className="shrink-0 font-medium underline hover:no-underline"
          >
            Discard &amp; start over
          </button>
        </div>
      )}
      {/* Basics */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold">Tell us about your place</h2>
        <div className="space-y-1">
          <Label htmlFor="title">Title</Label>
          <Input
            id="title"
            value={form.title}
            onChange={(e) => set("title", e.target.value)}
            placeholder="Rest, Relax, Refresh"
            maxLength={100}
          />
          <p className="text-right text-xs text-muted-foreground">
            {form.title.length}/100
          </p>
        </div>
        <div className="space-y-1">
          <Label htmlFor="description">Description</Label>
          <Textarea
            id="description"
            value={form.description}
            onChange={(e) => set("description", e.target.value)}
            placeholder="Describe your space, the neighbourhood, and what makes it special."
            rows={5}
            maxLength={4000}
          />
          <p className="text-right text-xs text-muted-foreground">
            {form.description.length}/4000
          </p>
        </div>
        <div className="space-y-2">
          <Label>Room type</Label>
          <RadioGroup
            value={form.roomType}
            onValueChange={(v) => set("roomType", v)}
            className="grid gap-2 sm:grid-cols-3"
          >
            {ROOM_TYPES.map((rt) => (
              <label
                key={rt.value}
                className={cn(
                  "flex cursor-pointer items-start gap-2 rounded-lg border p-3",
                  form.roomType === rt.value && "border-brand ring-1 ring-brand"
                )}
              >
                <RadioGroupItem value={rt.value} className="mt-0.5" />
                <span>
                  <span className="block text-sm font-medium">{rt.label}</span>
                  <span className="block text-xs text-muted-foreground">{rt.hint}</span>
                </span>
              </label>
            ))}
          </RadioGroup>
        </div>
      </section>

      {/* Capacity */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold">Rooms & guests</h2>
        <div className="divide-y rounded-xl border sm:max-w-md">
          {counter("bedrooms", "Bedrooms", 1, 4)}
          {counter("beds", "Beds", 1, 4)}
          {counter("bathrooms", "Bathrooms", 1, 4)}
          {counter("maxGuests", "Max guests", 1, 20)}
          {counter("maxInfants", "Max infants", 0, 10)}
        </div>
      </section>

      {/* Private address — admin only, never shown to guests */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold">Private address</h2>
        <p className="text-sm text-muted-foreground">
          Your exact unit, for the platform only. This is{" "}
          <span className="font-medium text-foreground">never shown to guests</span> —
          only the admin team can see it.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="flatNumber">Flat / unit number</Label>
            <Input
              id="flatNumber"
              value={form.flatNumber}
              onChange={(e) => set("flatNumber", e.target.value.toUpperCase())}
              placeholder="L1234"
              maxLength={5}
            />
            <p className="text-xs text-muted-foreground">
              One letter then 4 digits, e.g. L1234
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="block">Block / tower</Label>
            <select
              id="block"
              value={form.block}
              onChange={(e) => set("block", e.target.value)}
              className="h-10 w-full rounded-md border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">Select block</option>
              {/* Keep a previously-saved block selectable even if an admin later
                  removed it from the catalog. */}
              {form.block && !blocks.includes(form.block) && (
                <option value={form.block}>{form.block}</option>
              )}
              {blocks.map((b) => (
                <option key={b} value={b}>
                  {b}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Property ID & map */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold">Property ID &amp; map</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="refCode">Property ID</Label>
            <Input
              id="refCode"
              value={form.refCode}
              onChange={(e) => set("refCode", e.target.value.toUpperCase())}
              placeholder="HAXGT"
              maxLength={PROPERTY_ID_MAX}
            />
            <p className="text-xs text-muted-foreground">
              Short code guests quote when they message us. 3–{PROPERTY_ID_MAX} letters or
              numbers, and no two listings can share one.{" "}
              {isEdit ? "Leave blank to keep the current code." : "Leave blank and we'll generate one."}
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="mapsUrl">Google Maps link</Label>
            <Input
              id="mapsUrl"
              type="url"
              inputMode="url"
              value={form.mapsUrl}
              onChange={(e) => set("mapsUrl", e.target.value)}
              placeholder="https://maps.app.goo.gl/…"
              maxLength={MAPS_URL_MAX}
            />
            <p className="text-xs text-muted-foreground">
              Optional. Shown to guests as the neighbourhood map — share the area,
              not your front door.
            </p>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="airbnbUrl">Airbnb listing link</Label>
            <Input
              id="airbnbUrl"
              type="url"
              inputMode="url"
              value={form.airbnbUrl}
              onChange={(e) => set("airbnbUrl", e.target.value)}
              placeholder="https://www.airbnb.co.in/rooms/12345678"
              maxLength={AIRBNB_URL_MAX}
            />
            <p className="text-xs text-muted-foreground">
              Optional. When set, guests who tap Reserve can choose between booking
              on Airbnb or booking direct with us.
            </p>
          </div>
        </div>
      </section>

      {isAdmin && (
        <section className="space-y-3">
          <h2 className="text-lg font-semibold">Admin</h2>
          <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 sm:max-w-md">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={form.guestFavorite}
              onChange={(e) => set("guestFavorite", e.target.checked)}
            />
            <span>
              <span className="block text-sm font-medium">Guest Favorite</span>
              <span className="block text-xs text-muted-foreground">
                Highlights this listing as one of the most-loved stays. Only
                admins can set this — a host edit never changes it.
              </span>
            </span>
          </label>
        </section>
      )}

      {/* Things guests should know */}
      <section className="space-y-4">
        <h2 className="text-lg font-semibold">Things guests should know</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="checkInTime">Check-in time</Label>
            <select
              id="checkInTime"
              value={form.checkInTime}
              onChange={(e) => set("checkInTime", e.target.value)}
              className="h-10 w-full rounded-md border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">Select check-in time</option>
              {CHECK_IN_TIMES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="checkOutTime">Checkout time</Label>
            <select
              id="checkOutTime"
              value={form.checkOutTime}
              onChange={(e) => set("checkOutTime", e.target.value)}
              className="h-10 w-full rounded-md border bg-background px-3 text-sm outline-none focus:ring-2 focus:ring-ring"
            >
              <option value="">Select checkout time</option>
              {CHECK_OUT_TIMES.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </div>
        </div>
        <div className="space-y-1">
          <Label htmlFor="houseRules">House rules</Label>
          <Textarea
            id="houseRules"
            value={form.houseRules}
            onChange={(e) => set("houseRules", e.target.value)}
            placeholder={"One per line, e.g.\nNo smoking\nNo parties or events\nPets allowed on request"}
            rows={4}
          />
          <p className="text-xs text-muted-foreground">
            Shown to guests under “Things to know”. One rule per line.
          </p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="wifiName">WiFi network (SSID)</Label>
            <Input
              id="wifiName"
              value={form.wifiName}
              onChange={(e) => set("wifiName", e.target.value)}
              placeholder="e.g. StayWithMe_5G"
              maxLength={80}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="wifiPassword">WiFi password</Label>
            <Input
              id="wifiPassword"
              value={form.wifiPassword}
              onChange={(e) => set("wifiPassword", e.target.value)}
              placeholder="Shown on the booking receipt"
              maxLength={80}
            />
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2">
            Private — printed on booking receipts only, never shown on the public listing.
          </p>
        </div>
      </section>

      {/* Amenities */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Amenities</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {amenities.map((a) => (
            <label
              key={a.key}
              className={cn(
                "flex cursor-pointer items-center gap-2 rounded-lg border p-2.5 text-sm",
                amenityKeys.includes(a.key) && "border-brand ring-1 ring-brand"
              )}
            >
              <input
                type="checkbox"
                checked={amenityKeys.includes(a.key)}
                onChange={() => toggleAmenity(a.key)}
              />
              {a.label}
            </label>
          ))}
        </div>
      </section>

      <section aria-labelledby="faq-editor-heading" className="space-y-4 rounded-2xl border border-foreground/10 bg-card/60 p-4 sm:p-6">
        <div>
          <h2 id="faq-editor-heading" className="text-lg font-semibold">Frequently asked questions</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Help guests feel ready to book. Your answers appear in a separate, expandable FAQs section.
          </p>
        </div>
        {faqs.map((faq, index) => (
          <fieldset key={index} className="space-y-3 rounded-xl border border-foreground/10 bg-background/60 p-4">
            <legend className="px-1 text-sm font-medium">FAQ {index + 1}</legend>
            <div className="space-y-1.5">
              <Label htmlFor={`faq-question-${index}`}>Question</Label>
              <Input
                id={`faq-question-${index}`}
                value={faq.question}
                onChange={(e) => setFaqs((current) => current.map((item, i) =>
                  i === index ? { ...item, question: e.target.value } : item
                ))}
                placeholder="e.g. Is early check-in available?"
                maxLength={FAQ_QUESTION_MAX}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`faq-answer-${index}`}>Answer</Label>
              <Textarea
                id={`faq-answer-${index}`}
                value={faq.answer}
                onChange={(e) => setFaqs((current) => current.map((item, i) =>
                  i === index ? { ...item, answer: e.target.value } : item
                ))}
                placeholder="Add the details guests should know before booking."
                maxLength={FAQ_ANSWER_MAX}
                rows={3}
                required
              />
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={`Remove FAQ ${index + 1}`}
              onClick={() => setFaqs((current) => current.filter((_, i) => i !== index))}
              className="gap-1.5 text-muted-foreground hover:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5" /> Remove
            </Button>
          </fieldset>
        ))}
        <Button
          type="button"
          variant="outline"
          className="gap-2 rounded-xl"
          disabled={faqs.length >= MAX_LISTING_FAQS}
          onClick={() => setFaqs((current) => [...current, { question: "", answer: "" }])}
        >
          <Plus className="h-4 w-4" /> Add a question
        </Button>
        <p className="text-xs text-muted-foreground">
          Optional, up to {MAX_LISTING_FAQS} questions. Leave empty to hide the FAQs section.
        </p>
      </section>

      {/* Photos */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Photos</h2>
        <p className="text-sm text-muted-foreground">
          The first photo is your cover. Add at least one.
        </p>
        <ImageUploader value={imageUrls} onChange={setImageUrls} />
      </section>

      {/* Pricing */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Pricing</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="price">Base price per night (₹)</Label>
            <Input
              id="price"
              type="number"
              min={1}
              value={form.basePriceRupees || ""}
              onChange={(e) => set("basePriceRupees", Number(e.target.value) || 0)}
              placeholder="2400"
            />
            <p className="text-xs text-muted-foreground">
              Guests see this plus the platform fee. You set only the base price.
            </p>
          </div>
          <div className="space-y-1">
            <Label htmlFor="discountedPrice">Discounted price per night (₹) — optional</Label>
            <Input
              id="discountedPrice"
              type="number"
              min={0}
              value={form.discountedPriceRupees || ""}
              onChange={(e) => set("discountedPriceRupees", Number(e.target.value) || 0)}
              placeholder="0"
            />
            <p
              className={
                discountPreview?.error
                  ? "text-xs font-medium text-destructive"
                  : discountPreview
                    ? "text-xs font-medium text-green-700"
                    : "text-xs text-muted-foreground"
              }
            >
              {discountPreview?.text ?? (
                <>
                  Put the listing on sale. Guests are charged this instead, with the
                  base price struck through. Leave blank or 0 for no discount.
                </>
              )}
            </p>
          </div>
        </div>

        <PriceInsight
          basePriceRupees={form.discountedPriceRupees || form.basePriceRupees}
          suggestedMinPaise={suggestedMinPaise}
          suggestedMaxPaise={suggestedMaxPaise}
        />

        <div className="space-y-4 rounded-2xl border border-brand/20 bg-brand/5 p-4 sm:p-5">
          <div>
            <h3 className="font-semibold">Minimum stay & monthly pricing</h3>
            <p className="mt-1 text-sm text-muted-foreground">
              Enter your price for 30 nights. We calculate the monthly stays
              discount against your base nightly price and prorate longer stays.
            </p>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="minimumNights">Minimum booking nights — optional</Label>
              <Input
                id="minimumNights"
                type="number"
                min={1}
                max={365}
                step={1}
                value={form.minimumNights || ""}
                onChange={(e) => {
                  const minimumNights = Number(e.target.value) || 0;
                  setForm((current) => ({
                    ...current,
                    minimumNights,
                    monthlyStayDiscountRupees: minimumNights ? current.monthlyStayDiscountRupees : 0,
                  }));
                }}
                placeholder="30"
                aria-describedby="minimumNightsHelp"
              />
              <p id="minimumNightsHelp" className="text-xs text-muted-foreground">
                Guests must book at least this many nights. Leave blank for no
                minimum. Monthly pricing applies to stays of 30 nights or more.
              </p>
            </div>
            <div className="space-y-1">
              <Label htmlFor="monthlyPrice">Amount for 30 nights (₹) — optional</Label>
              <Input
                id="monthlyPrice"
                type="number"
                min={0}
                max={100_000_000}
                step={1}
                value={form.monthlyPriceRupees || ""}
                onChange={(e) => {
                  const monthlyPriceRupees = Number(e.target.value) || 0;
                  setForm((current) => ({
                    ...current,
                    monthlyPriceRupees,
                    monthlyStayDiscountRupees: monthlyPriceRupees > 0 ? 0 : current.monthlyStayDiscountRupees,
                  }));
                }}
                placeholder="30000"
                aria-describedby="monthlyPriceHelp"
              />
              <p id="monthlyPriceHelp" className="text-xs text-muted-foreground">
                Before Platform Fee. For 44 nights: this amount ÷ 30 × 44.
                Replaces nightly sale pricing for monthly stays; the calculated
                savings are not deducted a second time. Leave blank for nightly pricing.
              </p>
            </div>
          </div>
          {monthlyPreview && longerStayPreview && (
            <div aria-live="polite" className="space-y-2 rounded-xl border border-brand/15 bg-background/70 p-3 text-sm">
              <p className="font-semibold">Guest price preview</p>
              <p>
                30-night rate:{" "}
                {monthlyPreview.savings > 0 && <span className="mr-2 text-muted-foreground line-through">{formatINR(monthlyPreview.regularTotal)}</span>}
                <strong className="text-brand-dark">{formatINR(monthlyPreview.total)}</strong>
              </p>
              {monthlyPreview.savings > 0 ? (
                <p className="text-xs font-medium text-green-700">
                  Save {formatINR(monthlyPreview.savings)}{monthlyPreview.savingsPercent > 0 ? ` (${monthlyPreview.savingsPercent}% off)` : ""} against the base nightly price.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">This rate is not lower than the base nightly total, so no savings will be advertised.</p>
              )}
              <p>
                {exampleNights} nights:{" "}
                {longerStayPreview.savings > 0 && <span className="mr-2 text-muted-foreground line-through">{formatINR(longerStayPreview.regularTotal)}</span>}
                <strong className="text-brand-dark">{formatINR(longerStayPreview.total)}</strong>
              </p>
              <p className="text-xs text-muted-foreground">
                Both prices include the {platformFeePercent}% Platform Fee. Extra nights use the same prorated rate.
              </p>
            </div>
          )}
          {form.monthlyStayDiscountRupees > 0 && (
            <p className="text-xs text-muted-foreground">
              Existing fixed discount: {formatINR(form.monthlyStayDiscountRupees * 100)}.
              It stays in effect until you enter a 30-night amount above, which replaces it.
            </p>
          )}
        </div>
      </section>

      {/* Cancellation policy */}
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Cancellation policy</h2>
        <p className="text-sm text-muted-foreground">
          Choose one. This is shown to guests; cancellations are coordinated with
          the platform.
        </p>
        <RadioGroup
          value={form.cancellationPolicy}
          onValueChange={(v) => set("cancellationPolicy", v)}
          className="grid gap-2 sm:grid-cols-3"
        >
          {policies.map((p) => (
            <label
              key={p.policy}
              className={cn(
                "flex cursor-pointer flex-col gap-1 rounded-lg border p-3",
                form.cancellationPolicy === p.policy && "border-brand ring-1 ring-brand"
              )}
            >
              <span className="flex items-center gap-2">
                <RadioGroupItem value={p.policy} />
                <span className="text-sm font-medium">{p.title}</span>
              </span>
              <span className="whitespace-pre-line break-words text-xs text-muted-foreground">{p.description}</span>
            </label>
          ))}
        </RadioGroup>
      </section>

      {error && <p className="text-sm text-destructive">{error}</p>}

      <div className="flex items-center gap-3 border-t pt-6">
        <Button type="submit" variant="brand" size="lg" disabled={submitting}>
          {submitting
            ? "Saving…"
            : isEdit
              ? "Save & resubmit for approval"
              : "Submit for approval"}
        </Button>
        <p className="text-sm text-muted-foreground">
          {isEdit
            ? "Editing sends the listing back to admin moderation."
            : "Your listing goes to admin moderation before it's published."}
        </p>
      </div>
      {!isEdit && (
        <p className="text-xs text-muted-foreground">
          Your progress is saved automatically on this device — you can safely
          reload and continue later.
        </p>
      )}
    </form>
  );
}
