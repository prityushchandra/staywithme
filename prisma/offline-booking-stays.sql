BEGIN;

CREATE TABLE "OfflineBookingStay" (
    "id" TEXT NOT NULL,
    "bookingId" TEXT NOT NULL,
    "checkIn" TIMESTAMP(3) NOT NULL,
    "checkOut" TIMESTAMP(3) NOT NULL,
    "blockId" TEXT,
    CONSTRAINT "OfflineBookingStay_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "OfflineBookingStay_valid_dates" CHECK ("checkOut" > "checkIn")
);

CREATE UNIQUE INDEX "OfflineBookingStay_blockId_key" ON "OfflineBookingStay"("blockId");
CREATE UNIQUE INDEX "OfflineBookingStay_bookingId_checkIn_checkOut_key" ON "OfflineBookingStay"("bookingId", "checkIn", "checkOut");
CREATE INDEX "OfflineBookingStay_checkIn_idx" ON "OfflineBookingStay"("checkIn");
ALTER TABLE "OfflineBookingStay" ADD CONSTRAINT "OfflineBookingStay_bookingId_fkey"
    FOREIGN KEY ("bookingId") REFERENCES "OfflineBooking"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OfflineBookingStay" ENABLE ROW LEVEL SECURITY;

COMMIT;
