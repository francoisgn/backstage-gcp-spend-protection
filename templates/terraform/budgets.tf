# Reference IaC for `mutationMode: gitops`: one Cloud Billing budget per budget file that gcp-spend-protection
# proposes (schemas/budget-file.schema.json), applied by YOUR pipeline after the merge request is merged. The same
# budget as `mutationMode: api` builds (plugins/gcp-spend-protection-common/src/engine/budget.ts): net of all credits,
# calendar month, the file's thresholds and, when present, its Pub/Sub topic.
# Resource: https://registry.terraform.io/providers/hashicorp/google/latest/docs/resources/billing_budget
# The pipeline's identity needs roles/billing.costsManager on the billing account, pubsub.topics.setIamPolicy on the
# notification topic (main.tf grants it on the topic when var.pipeline_sa_email is set), and
# resourcemanager.projects.get on each project whose file has no projectNumber (docs/iam-permissions.md), through
# workload identity federation bound to one protected branch; no long-lived key.

variable "budget_files_dir" {
  description = "Directory of the budget files (gcpSpendProtection.gitops.pathTemplate, default gcp-spend-budgets)."
  type        = string
  default     = "gcp-spend-budgets"
}
variable "budgets_billing_account_id" {
  description = "Cloud Billing account that holds the budgets (<billing-account-id>)."
  type        = string
}

locals {
  budget_files = {
    for f in fileset(var.budget_files_dir, "*.json") :
    trimsuffix(f, ".json") => jsondecode(file("${var.budget_files_dir}/${f}"))
    if f != "budget-file.schema.json"
  }
}

# A file without projectNumber is resolved from its project id.
data "google_project" "budget_target" {
  for_each   = { for k, v in local.budget_files : k => v if try(v.projectNumber, null) == null }
  project_id = each.value.projectId
}

# Keep the file's display name: gcp-spend-protection ties the budget's notifications to the project by it.
resource "google_billing_budget" "gcp_spend" {
  for_each        = local.budget_files
  billing_account = var.budgets_billing_account_id
  display_name    = each.value.displayName

  budget_filter {
    projects               = ["projects/${try(each.value.projectNumber, null) != null ? each.value.projectNumber : data.google_project.budget_target[each.key].number}"]
    credit_types_treatment = "INCLUDE_ALL_CREDITS"
    calendar_period        = "MONTH"
  }

  amount {
    specified_amount {
      currency_code = each.value.currencyCode
      units         = each.value.amount.units
      nanos         = each.value.amount.nanos
    }
  }

  # threshold_percent is 1.0-based (0.5 = 50 %), as in the file.
  dynamic "threshold_rules" {
    for_each = each.value.thresholdRules
    content {
      threshold_percent = threshold_rules.value.thresholdPercent
      spend_basis       = threshold_rules.value.spendBasis
    }
  }

  dynamic "all_updates_rule" {
    for_each = try(each.value.pubsubTopic, null) != null ? [each.value.pubsubTopic] : []
    content {
      pubsub_topic   = all_updates_rule.value
      schema_version = "1.0"
    }
  }
}
