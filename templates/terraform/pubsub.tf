# Budget notifications: topic + OIDC push subscription to the plugin (ADR 0002). Reference only.
#
# Trust boundary (docs/iam-permissions.md, "The budget topic is a trust boundary"): the push token authenticates the
# subscription, not the publisher, so whoever may publish on this topic is trusted by the plugin. Use for
# var.pubsub_project_id a project of its own where no one holds a broad role (owner, editor, Pub/Sub administrator or
# publisher), and add no binding on the topic beyond the one of main.tf that the Budgets API requires.

variable "pubsub_project_id" {
  description = "Project of the budget notification topic."
  type        = string
}
variable "push_endpoint" {
  description = "https://<backstage-host>/api/gcp-spend-protection/v1/pubsub/budget"
  type        = string
}
variable "push_audience" {
  description = "Audience of the OIDC token; same value as gcpSpendProtection.pubsub.expectedAudience."
  type        = string
}
variable "push_sa_email" {
  description = "Service account that signs the push token; same as gcpSpendProtection.pubsub.expectedServiceAccount."
  type        = string
}

resource "google_pubsub_topic" "budget" {
  project = var.pubsub_project_id
  name    = "spend-protection-budget"
}

resource "google_pubsub_subscription" "budget_push" {
  project = var.pubsub_project_id
  name    = "spend-protection-budget-push"
  topic   = google_pubsub_topic.budget.id

  push_config {
    push_endpoint = var.push_endpoint
    oidc_token {
      service_account_email = var.push_sa_email
      audience              = var.push_audience
    }
  }
}
