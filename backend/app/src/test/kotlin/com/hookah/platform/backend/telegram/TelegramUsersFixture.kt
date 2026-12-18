package com.hookah.platform.backend.telegram

import com.hookah.platform.backend.identity.TelegramIdentity
import com.hookah.platform.backend.identity.TelegramUserId
import com.hookah.platform.backend.identity.UserId
import com.hookah.platform.backend.telegram.db.UserRepository
import io.mockk.coEvery
import io.mockk.mockk

internal fun fixtureIdentity(id: Long): TelegramIdentity? = TelegramIdentity.linked(UserId(id), TelegramUserId(id))

internal fun telegramUsers(): UserRepository =
    mockk<UserRepository>(relaxed = true).also { repository ->
        coEvery { repository.resolveTelegram(any()) } answers { fixtureIdentity(firstArg<Long>()) }
    }
