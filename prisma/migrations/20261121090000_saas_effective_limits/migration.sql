-- SHIELD: plans (SaaS base + add-ons): the allowances a SaaS subscription gives, read from Base316 (base plan + add-ons).
ALTER TABLE "organisation_plans" ADD COLUMN     "effective_limits" JSONB;
