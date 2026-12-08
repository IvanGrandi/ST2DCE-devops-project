terraform {
  required_version = ">= 1.6"

  backend "kubernetes" {
    secret_suffix = "preview"
    namespace     = "default"
    config_path   = "~/.kube/config"
  }

  required_providers {
    kubernetes = {
      source  = "hashicorp/kubernetes"
      version = "~> 2.38"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.9"
    }
  }
}

provider "kubernetes" {
  config_path    = pathexpand(var.kubeconfig_path)
  config_context = var.kube_context
}

locals {
  namespace = "pr-${var.pr_number}"
}

resource "kubernetes_namespace_v1" "preview" {
  metadata {
    name = local.namespace
    labels = {
      environment                    = "preview"
      pr                             = tostring(var.pr_number)
      "app.kubernetes.io/managed-by" = "terraform"
    }
  }
}

resource "random_password" "postgres" {
  length  = 24
  special = false
}

resource "kubernetes_secret_v1" "postgres" {
  metadata {
    name      = "postgres-secret"
    namespace = kubernetes_namespace_v1.preview.metadata[0].name
  }

  data = {
    password = random_password.postgres.result
  }
}
