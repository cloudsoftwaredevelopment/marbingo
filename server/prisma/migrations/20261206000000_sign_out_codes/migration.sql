-- CreateTable
CREATE TABLE "sign_out_codes" (
    "id" SERIAL NOT NULL,
    "agent_id" INTEGER NOT NULL,
    "issued_by_id" INTEGER NOT NULL,
    "code_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "used_at" TIMESTAMPTZ,
    "revoked_at" TIMESTAMPTZ,

    CONSTRAINT "sign_out_codes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sign_out_codes_agent_id_created_at_idx" ON "sign_out_codes"("agent_id", "created_at");

-- AddForeignKey
ALTER TABLE "sign_out_codes" ADD CONSTRAINT "sign_out_codes_agent_id_fkey" FOREIGN KEY ("agent_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sign_out_codes" ADD CONSTRAINT "sign_out_codes_issued_by_id_fkey" FOREIGN KEY ("issued_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
