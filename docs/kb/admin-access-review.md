---
title: IT runbook - high-risk access review
roles: IT_ADMIN
---
## When this applies
AWS Production and Workday Admin requests after the manager approves them.

## Checks
- The requester is in the owning department (Engineering for AWS Production, HR for Workday Admin). The assistant already refuses other departments.
- The reason names a concrete task, such as on-call duty or a payroll run.
- The person has completed security training in the last 12 months.

## Granting
Grant AWS Production through the on-call group with a 90-day expiry. Grant Workday Admin for the named task only. Record the decision on the request.
