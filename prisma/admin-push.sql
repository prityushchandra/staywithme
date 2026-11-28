BEGIN;

-- CreateTable
CREATE TABLE "AdminPushSubscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "arrivalReminders" BOOLEAN NOT NULL DEFAULT false,
    "lastTestAttemptAt" TIMESTAMP(3),
    "lastTestSentAt" TIMESTAMP(3),
    "testConfirmedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AdminPushSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ArrivalPushDelivery" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "bookingKey" TEXT NOT NULL,
    "arrivalDate" DATE NOT NULL,
    "claimId" TEXT,
    "lockedUntil" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ArrivalPushDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AdminPushSubscription_endpoint_key" ON "AdminPushSubscription"("endpoint");

-- CreateIndex
CREATE INDEX "AdminPushSubscription_userId_idx" ON "AdminPushSubscription"("userId");

-- CreateIndex
CREATE INDEX "ArrivalPushDelivery_arrivalDate_idx" ON "ArrivalPushDelivery"("arrivalDate");

-- CreateIndex
CREATE UNIQUE INDEX "ArrivalPushDelivery_subscriptionId_bookingKey_arrivalDate_key" ON "ArrivalPushDelivery"("subscriptionId", "bookingKey", "arrivalDate");

-- AddForeignKey
ALTER TABLE "AdminPushSubscription" ADD CONSTRAINT "AdminPushSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ArrivalPushDelivery" ADD CONSTRAINT "ArrivalPushDelivery_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "AdminPushSubscription"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Device credentials are server-only, never available through Supabase's public API.
ALTER TABLE "AdminPushSubscription" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "ArrivalPushDelivery" ENABLE ROW LEVEL SECURITY;

COMMIT;
