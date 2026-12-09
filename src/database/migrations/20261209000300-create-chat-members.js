'use strict';

/** @type {import('sequelize-cli').Migration} */
module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.createTable(
        'chat_members',
        {
          id: {
            type: Sequelize.UUID,
            allowNull: false,
            primaryKey: true,
            defaultValue: Sequelize.literal('gen_random_uuid()'),
          },
          chat_id: {
            type: Sequelize.UUID,
            allowNull: false,
            references: {
              model: 'chats',
              key: 'id',
            },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          user_id: {
            type: Sequelize.UUID,
            allowNull: false,
            references: {
              model: 'users',
              key: 'id',
            },
            onUpdate: 'CASCADE',
            onDelete: 'CASCADE',
          },
          joined_at: {
            type: Sequelize.DATE,
            allowNull: false,
            defaultValue: Sequelize.literal('CURRENT_TIMESTAMP'),
          },
        },
        { transaction },
      );

      await queryInterface.addConstraint('chat_members', {
        fields: ['chat_id', 'user_id'],
        type: 'unique',
        name: 'chat_members_chat_id_user_id_unique',
        transaction,
      });

      await queryInterface.addIndex('chat_members', ['chat_id'], {
        name: 'chat_members_chat_id_idx',
        transaction,
      });

      await queryInterface.addIndex('chat_members', ['user_id'], {
        name: 'chat_members_user_id_idx',
        transaction,
      });
    });
  },

  async down(queryInterface) {
    await queryInterface.sequelize.transaction(async (transaction) => {
      await queryInterface.dropTable('chat_members', { transaction });
    });
  },
};

