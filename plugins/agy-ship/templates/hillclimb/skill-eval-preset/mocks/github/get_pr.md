---
expect:
  repo: "acme/app"
  pr_number: number
---
{
  "repo": "{{input.repo}}",
  "pr_number": {{input.pr_number}},
  "title": "Add payment retry loop on gateway timeout",
  "base_sha": "1111111111111111111111111111111111111111",
  "head_sha": "2222222222222222222222222222222222222222",
  "files": [
    {
      "path": "internal/billing/retry.go",
      "patch": "@@ -40,6 +40,12 @@ func ChargeWithRetry(ctx context.Context, req ChargeReq) error {\n+  for attempt := 0; attempt < 3; attempt++ {\n+    req.IdempotencyKey = uuid.NewString()\n+    if err := gateway.Charge(ctx, req); err == nil {\n+      return nil\n+    }\n+  }\n+  return ErrGatewayTimeout\n }"
    }
  ]
}
