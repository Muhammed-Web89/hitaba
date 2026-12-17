-- Sahibin izniyle herkese bulanık gösterilen fotoğraflar. Önceden yüklenenler kapalı kalır.
ALTER TABLE "Photo" ADD COLUMN "isPublic" BOOLEAN NOT NULL DEFAULT false;

-- Bulanık fotoğrafı net görme hakkı (ilk açılış serbest, sonrakiler sahibinin izniyle).
CREATE TABLE "PhotoReveal" (
    "viewerId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "opens" INTEGER NOT NULL DEFAULT 0,
    "granted" INTEGER NOT NULL DEFAULT 0,
    "openUntil" TIMESTAMP(3),
    "requestedAt" TIMESTAMP(3),
    "declinedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PhotoReveal_pkey" PRIMARY KEY ("viewerId","ownerId")
);

CREATE INDEX "PhotoReveal_ownerId_idx" ON "PhotoReveal"("ownerId");

ALTER TABLE "PhotoReveal" ADD CONSTRAINT "PhotoReveal_viewerId_fkey" FOREIGN KEY ("viewerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PhotoReveal" ADD CONSTRAINT "PhotoReveal_ownerId_fkey" FOREIGN KEY ("ownerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
