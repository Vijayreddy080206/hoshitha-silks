CREATE TYPE "public"."coupon_kind" AS ENUM('percent', 'flat');--> statement-breakpoint
CREATE TABLE "coupon" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"kind" "coupon_kind" NOT NULL,
	"value" integer NOT NULL,
	"min_order_paise" bigint DEFAULT 0 NOT NULL,
	"max_discount_paise" bigint,
	"max_uses" integer,
	"used_count" integer DEFAULT 0 NOT NULL,
	"expires_at" timestamp with time zone,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "coupon_code_unique" UNIQUE("code"),
	CONSTRAINT "coupon_value_chk" CHECK ("coupon"."value" > 0),
	CONSTRAINT "coupon_min_order_chk" CHECK ("coupon"."min_order_paise" >= 0),
	CONSTRAINT "coupon_used_chk" CHECK ("coupon"."used_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "webhook_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"event_id" text NOT NULL,
	"event_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"processed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "order" ALTER COLUMN "subtotal_paise" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "order" ALTER COLUMN "extras_paise" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "order" ALTER COLUMN "shipping_paise" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "order" ALTER COLUMN "total_paise" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "order_item" ALTER COLUMN "unit_price_paise" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "order_item" ALTER COLUMN "extras_paise" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "product" ALTER COLUMN "price_paise" SET DATA TYPE bigint;--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_provider_event_idx" ON "webhook_event" USING btree ("provider","event_id");--> statement-breakpoint
CREATE INDEX "order_created_idx" ON "order" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "order_item_product_idx" ON "order_item" USING btree ("product_id");--> statement-breakpoint
CREATE INDEX "order_message_retry_idx" ON "order_message" USING btree ("state","locked_at","attempts");--> statement-breakpoint
ALTER TABLE "order" ADD CONSTRAINT "order_subtotal_chk" CHECK ("order"."subtotal_paise" >= 0);--> statement-breakpoint
ALTER TABLE "order" ADD CONSTRAINT "order_extras_chk" CHECK ("order"."extras_paise" >= 0);--> statement-breakpoint
ALTER TABLE "order" ADD CONSTRAINT "order_shipping_chk" CHECK ("order"."shipping_paise" >= 0);--> statement-breakpoint
ALTER TABLE "order" ADD CONSTRAINT "order_total_nonneg_chk" CHECK ("order"."total_paise" >= 0);--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_unit_price_chk" CHECK ("order_item"."unit_price_paise" >= 0);--> statement-breakpoint
ALTER TABLE "order_item" ADD CONSTRAINT "order_item_extras_chk" CHECK ("order_item"."extras_paise" >= 0);