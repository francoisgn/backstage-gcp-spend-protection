# Reference IAM bindings for the Backstage backend's service account (docs/iam-permissions.md). Adapt in your landing
# zone; every value is a variable. Enforcement bindings are opt-in (var.enable_enforcement). This file uses the topic of
# pubsub.tf (same module): the budget topic binding below needs it.

variable "backstage_sa_email" {
  description = "Service account of the Backstage backend (<service-account-email>)."
  type        = string
}
variable "billing_account_id" {
  description = "Cloud Billing account id (<billing-account-id>)."
  type        = string
}
variable "query_project_id" {
  description = "Project that runs the BigQuery jobs (<gcp-project-id>)."
  type        = string
}
variable "export_project_id" {
  description = "Project of the billing export dataset."
  type        = string
}
variable "export_dataset_id" {
  description = "Dataset of the standard usage cost export."
  type        = string
}
variable "pipeline_sa_email" {
  description = "mutationMode gitops: identity of the IaC pipeline that applies budgets.tf (<service-account-email>); empty: no binding."
  type        = string
  default     = ""
}
variable "mutation_mode_api" {
  description = "true when gcpSpendProtection.mutationMode is api (the plugin writes budgets itself)."
  type        = bool
  default     = true
}

resource "google_project_iam_member" "bq_job_user" {
  project = var.query_project_id
  role    = "roles/bigquery.jobUser"
  member  = "serviceAccount:${var.backstage_sa_email}"
}

resource "google_bigquery_dataset_iam_member" "export_viewer" {
  project    = var.export_project_id
  dataset_id = var.export_dataset_id
  role       = "roles/bigquery.dataViewer"
  member     = "serviceAccount:${var.backstage_sa_email}"
}

resource "google_billing_account_iam_member" "budgets" {
  count              = var.mutation_mode_api ? 1 : 0
  billing_account_id = var.billing_account_id
  role               = "roles/billing.costsManager"
  member             = "serviceAccount:${var.backstage_sa_email}"
}

# The Budgets API requires `pubsub.topics.setIamPolicy` on the notification topic from whoever writes a budget with
# `notificationsRule.pubsubTopic` ("If not set, the API call fails with PERMISSION_DENIED": NotificationsRule.pubsubTopic,
# Budget API discovery document revision 20261201). Least privilege: a custom role holding that one permission,
# granted on the topic only, never a Pub/Sub administrator role on the project. A topic carries its own IAM policy
# (`projects.topics.setIamPolicy`, Pub/Sub API discovery document revision 20261202); a project custom role is granted
# as `projects/<project>/roles/<role-id>` (Terraform google provider docs, pubsub_topic_iam and
# google_project_iam_custom_role, hashicorp/terraform-provider-google a589d8c). Not verified here: whether this
# permission is supported in custom roles (IAM "custom roles permissions support" page); if your organization refuses
# it, grant a predefined role that holds it on the topic only, after review (docs/iam-permissions.md).
# Whoever holds this permission can grant themselves the right to publish on the topic, which the plugin trusts: bind
# it to no one else than the members below.
locals {
  budget_topic_iam_members = compact([
    var.mutation_mode_api ? "serviceAccount:${var.backstage_sa_email}" : "",
    var.pipeline_sa_email != "" ? "serviceAccount:${var.pipeline_sa_email}" : "",
  ])
}

resource "google_project_iam_custom_role" "budget_topic_iam" {
  count       = length(local.budget_topic_iam_members) > 0 ? 1 : 0
  project     = var.pubsub_project_id
  role_id     = "gcpSpendBudgetTopicIam"
  title       = "gcp-spend-protection budget topic IAM"
  description = "Lets a budget writer attach the budget notification topic (Budgets API notificationsRule.pubsubTopic)."
  permissions = ["pubsub.topics.setIamPolicy"]
}

resource "google_pubsub_topic_iam_member" "budget_topic_iam" {
  for_each = toset(local.budget_topic_iam_members)
  project  = google_pubsub_topic.budget.project
  topic    = google_pubsub_topic.budget.name
  role     = google_project_iam_custom_role.budget_topic_iam[0].name
  member   = each.value
}
