-- CreateTable
CREATE TABLE "DiscordLink" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "discordId" TEXT NOT NULL,
    "discordName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DiscordLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscordSanction" (
    "id" TEXT NOT NULL,
    "discordId" TEXT NOT NULL,
    "moderatorId" TEXT,
    "kind" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "durationMinutes" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DiscordSanction_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscordTicket" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "discordId" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "closedBy" TEXT,

    CONSTRAINT "DiscordTicket_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscordDraft" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "staffMessageId" TEXT,
    "publishedMessageId" TEXT,
    "decidedBy" TEXT,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DiscordDraft_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DiscordState" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DiscordState_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "DiscordLink_userId_key" ON "DiscordLink"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "DiscordLink_discordId_key" ON "DiscordLink"("discordId");

-- CreateIndex
CREATE INDEX "DiscordSanction_discordId_createdAt_idx" ON "DiscordSanction"("discordId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "DiscordTicket_threadId_key" ON "DiscordTicket"("threadId");

-- CreateIndex
CREATE INDEX "DiscordTicket_discordId_openedAt_idx" ON "DiscordTicket"("discordId", "openedAt");

-- CreateIndex
CREATE UNIQUE INDEX "DiscordDraft_sourceRef_key" ON "DiscordDraft"("sourceRef");

-- CreateIndex
CREATE INDEX "DiscordDraft_status_createdAt_idx" ON "DiscordDraft"("status", "createdAt");

-- AddForeignKey
ALTER TABLE "DiscordLink" ADD CONSTRAINT "DiscordLink_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

