# Plans a brand-new environment (empty state) against a mocked AWS provider: no credentials, no AWS
# calls. Catches count/for_each values that are only known after apply, which `validate` misses and
# which only break the first deploy of an environment.

mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = {
      json = "{\"Version\":\"2012-10-17\",\"Statement\":[]}"
    }
  }
}

mock_provider "archive" {}

run "plan_from_empty_state" {
  command = plan
}
